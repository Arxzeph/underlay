use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, Window, WindowEvent};

use crate::settings;

/// Minimum number of pixels of the widget that must stay on its monitor.
const MIN_VISIBLE_PX: i32 = 100;
/// Debounce delay between the last Moved/Resized event and the state write.
const SAVE_DEBOUNCE: Duration = Duration::from_millis(400);

/// Widget flags shared between settings, tray, and widget_set_hidden.
#[derive(Default)]
pub struct WidgetFlags {
    /// Content hidden by the frontend (idle / fullscreen).
    pub hidden: AtomicBool,
    /// clickThrough from settings.
    pub click_through: AtomicBool,
    /// window.locked from settings. Unlocked widgets always take the mouse so they can be dragged.
    pub unlocked: AtomicBool,
    /// Debounce generation for window-state saves.
    generation: AtomicU64,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
struct Rect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WindowState {
    last_monitor: Option<String>,
    monitors: HashMap<String, Rect>,
}

/// Key identifying a monitor: "<name>@<w>x<h>".
fn monitor_key(m: &Monitor) -> String {
    let name = m.name().map(String::as_str).unwrap_or("unnamed");
    let size = m.size();
    format!("{name}@{}x{}", size.width, size.height)
}

fn state_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = crate::paths::config_dir(app)?;
    Ok(dir.join("window-state.json"))
}

fn load_state(app: &AppHandle) -> WindowState {
    let path = match state_path(app) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("window-state: {e}");
            return WindowState::default();
        }
    };
    match fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
            eprintln!("window-state: invalid JSON, ignoring: {e}");
            WindowState::default()
        }),
        Err(e) if e.kind() == ErrorKind::NotFound => WindowState::default(),
        Err(e) => {
            eprintln!("window-state: read failed: {e}");
            WindowState::default()
        }
    }
}

/// Writes the current widget rect under its monitor key. Runs off the event thread.
fn persist_widget_state(window: &Window) -> Result<(), String> {
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;
    // Minimized windows report a far off-screen position; do not persist that.
    if pos.x <= -30000 || pos.y <= -30000 {
        return Ok(());
    }
    let monitor = window.current_monitor().map_err(|e| e.to_string())?;
    let key = monitor
        .as_ref()
        .map(monitor_key)
        .unwrap_or_else(|| "primary".to_string());

    let app = window.app_handle();
    let mut state = load_state(app);
    state.last_monitor = Some(key.clone());
    state.monitors.insert(
        key,
        Rect {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        },
    );
    let text = serde_json::to_string_pretty(&state).map_err(|e| e.to_string())?;
    settings::write_atomic(&state_path(app)?, text.as_bytes())
}

/// Clamps a saved rect so at least MIN_VISIBLE_PX of the window stays on the monitor.
fn clamp_to_monitor(rect: Rect, monitor: &Monitor) -> (i32, i32) {
    let mp = monitor.position();
    let ms = monitor.size();
    let w = i32::try_from(rect.width).unwrap_or(i32::MAX);
    let h = i32::try_from(rect.height).unwrap_or(i32::MAX);
    let min_x = mp.x - w + MIN_VISIBLE_PX;
    let max_x = mp.x + i32::try_from(ms.width).unwrap_or(i32::MAX) - MIN_VISIBLE_PX;
    let min_y = mp.y - h + MIN_VISIBLE_PX;
    let max_y = mp.y + i32::try_from(ms.height).unwrap_or(i32::MAX) - MIN_VISIBLE_PX;
    (rect.x.max(min_x).min(max_x), rect.y.max(min_y).min(max_y))
}

/// Places the widget on startup and applies click-through from settings.
/// Restores the last monitor's rect when that monitor is still connected, else lower-left of primary.
pub fn restore_widget(app: &AppHandle) {
    let Some(window) = app.get_webview_window("widget") else {
        eprintln!("restore_widget: widget window missing");
        return;
    };
    let (locked, click_through) = settings::read_window_flags(app);
    set_window_flags(app, locked, click_through);

    let state = load_state(app);
    let monitors = window.available_monitors().unwrap_or_else(|e| {
        eprintln!("available_monitors: {e}");
        Vec::new()
    });

    let mut placed = false;
    if let Some(last) = state.last_monitor.as_ref() {
        let saved = state.monitors.get(last).copied();
        let mon = monitors.iter().find(|m| &monitor_key(m) == last);
        if let (Some(rect), Some(mon)) = (saved, mon) {
            if rect.width >= 100 && rect.height >= 50 {
                if let Err(e) = window.set_size(PhysicalSize::new(rect.width, rect.height)) {
                    eprintln!("restore size: {e}");
                }
            }
            let (x, y) = clamp_to_monitor(rect, mon);
            match window.set_position(PhysicalPosition::new(x, y)) {
                Ok(()) => placed = true,
                Err(e) => eprintln!("restore position: {e}"),
            }
        }
    }

    if !placed {
        match window.primary_monitor() {
            Ok(Some(primary)) => {
                let p = primary.position();
                let s = primary.size();
                let x = p.x + (f64::from(s.width) * 0.06) as i32;
                let y = p.y + (f64::from(s.height) * 0.55) as i32;
                if let Err(e) = window.set_position(PhysicalPosition::new(x, y)) {
                    eprintln!("default position: {e}");
                }
            }
            Ok(None) => eprintln!("no primary monitor; widget left at configured position"),
            Err(e) => eprintln!("primary_monitor: {e}"),
        }
    }

    // Z-order (bottom, lifted during Show Desktop) is owned by desktop_pin, not Tauri.
    match window.hwnd() {
        Ok(hwnd) => crate::desktop_pin::start(hwnd.0 as isize),
        Err(e) => eprintln!("widget hwnd: {e}"),
    }
}

/// Applies the effective ignore-cursor-events state:
/// (clickThrough AND locked AND pointer not on the controls) OR hidden.
fn apply_effective_ignore(app: &AppHandle) {
    let flags = app.state::<WidgetFlags>();
    let passthrough =
        flags.click_through.load(Ordering::SeqCst) && !flags.unlocked.load(Ordering::SeqCst);
    let hidden = flags.hidden.load(Ordering::SeqCst);
    // While click-through and visible, a mouse hook catches right-clicks on the lyrics and
    // watches the pointer; over the playback controls the widget takes the mouse after all.
    crate::context_menu::set_catching(app, passthrough && !hidden);
    let ignore = (passthrough && !crate::context_menu::is_hot()) || hidden;
    if let Some(window) = app.get_webview_window("widget") {
        if let Err(e) = window.set_ignore_cursor_events(ignore) {
            eprintln!("set_ignore_cursor_events: {e}");
        }
        // That call rewrites the window's extended style, which can drop the topmost bit the
        // desktop pin set during Show Desktop; put the z-order back right away.
        crate::desktop_pin::reassert();
    }
}

/// Re-applies the widget's cursor-event mode (the pointer entered or left the controls).
pub fn refresh_cursor_mode(app: &AppHandle) {
    apply_effective_ignore(app);
}

/// Records the window flags from settings and re-applies the widget's cursor-event mode.
pub fn set_window_flags(app: &AppHandle, locked: bool, click_through: bool) {
    let flags = app.state::<WidgetFlags>();
    flags.click_through.store(click_through, Ordering::SeqCst);
    flags.unlocked.store(!locked, Ordering::SeqCst);
    apply_effective_ignore(app);
}

/// Schedules a debounced save of the widget rect. Only the last event within the debounce window writes.
fn schedule_state_save(window: &Window) {
    let app = window.app_handle().clone();
    let generation = app
        .state::<WidgetFlags>()
        .generation
        .fetch_add(1, Ordering::SeqCst)
        + 1;
    let window = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SAVE_DEBOUNCE);
        if app.state::<WidgetFlags>().generation.load(Ordering::SeqCst) != generation {
            return;
        }
        if let Err(e) = persist_widget_state(&window) {
            eprintln!("save window-state: {e}");
        }
    });
}

/// Window event hook: hides the settings window on close and persists widget geometry.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    match window.label() {
        "settings" => {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if let Err(e) = window.hide() {
                    eprintln!("hide settings: {e}");
                }
            }
        }
        "widget" => {
            if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
                schedule_state_save(window);
            }
        }
        _ => {}
    }
}

/// Shows, unminimizes, and focuses the settings window.
pub fn show_settings(app: &AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("settings")
        .ok_or("settings window is missing")?;
    window.show().map_err(|e| e.to_string())?;
    if let Err(e) = window.unminimize() {
        eprintln!("unminimize settings: {e}");
    }
    window.set_focus().map_err(|e| e.to_string())
}

/// Shows and focuses the settings window.
#[tauri::command]
pub fn open_settings(app: AppHandle) -> Result<(), String> {
    show_settings(&app)
}

/// Marks the widget content hidden or visible; hidden widgets ignore cursor events.
#[tauri::command]
pub fn widget_set_hidden(app: AppHandle, hidden: bool) -> Result<(), String> {
    app.state::<WidgetFlags>()
        .hidden
        .store(hidden, Ordering::SeqCst);
    apply_effective_ignore(&app);
    Ok(())
}
