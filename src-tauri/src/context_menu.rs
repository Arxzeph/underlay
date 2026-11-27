//! Right-click menu on the widget (playback, Lock/Unlock position, Click-through, Settings) and
//! pointer tracking for the widget while it is click-through.
//!
//! When the widget takes the mouse (unlocked, or click-through off) the webview's `contextmenu`
//! event calls `widget_menu`. When it is click-through, Windows routes the mouse past it, so a
//! low-level mouse hook (installed on the desktop-pin thread, which pumps messages) does three
//! things, only while nothing but the desktop is in front of the widget:
//! - catches a right-click on the visible lyrics, swallows it, and opens the same menu;
//! - reports whether the pointer is over the widget's content (`widget://pointer`), so the
//!   playback controls can fade in;
//! - lets the mouse reach the widget while the pointer is over the controls / progress bar
//!   ("hot" rect), so they can be clicked. Everywhere else clicks go to the desktop as before.

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::Deserialize;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuEvent, MenuItemBuilder, PredefinedMenuItem};
use tauri::{AppHandle, Emitter, Manager};

use crate::settings;

static APP: OnceLock<AppHandle> = OnceLock::new();
/// True while the widget is click-through and showing content: the hook watches the mouse.
static CATCH: AtomicBool = AtomicBool::new(false);
/// Pointer over the widget's content (last value sent to the widget).
static OVER: AtomicBool = AtomicBool::new(false);
/// Pointer over the controls: the widget takes the mouse although it is click-through.
static HOT: AtomicBool = AtomicBool::new(false);
/// Visible content of the widget, physical px relative to the window's top-left.
static HIT: Mutex<Option<Rect>> = Mutex::new(None);
/// Playback controls + progress bar, same units.
static HOT_RECT: Mutex<Option<Rect>> = Mutex::new(None);
/// What the widget is playing: 0 = nothing, 1 = paused, 2 = playing.
static PLAYING: AtomicU8 = AtomicU8::new(0);

type Rect = (i32, i32, i32, i32);

const ID_TOGGLE: &str = "widget_player_toggle";
const ID_NEXT: &str = "widget_player_next";
const ID_PREVIOUS: &str = "widget_player_previous";
const ID_LOCK: &str = "widget_lock";
const ID_CLICK: &str = "widget_click_through";
const ID_SETTINGS: &str = "widget_settings";

/// Remembers the app handle for the hook (call once in setup).
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

/// Whether the hook should watch the mouse (widget ignores the mouse and is not hidden). Turning
/// it off also drops the hover and hot states; the caller re-applies the cursor mode afterwards.
pub fn set_catching(app: &AppHandle, on: bool) {
    CATCH.store(on, Ordering::SeqCst);
    if !on {
        HOT.store(false, Ordering::SeqCst);
        if OVER.swap(false, Ordering::SeqCst) {
            emit_pointer(app, false);
        }
    }
}

/// True while the pointer is over the controls of a click-through widget.
pub fn is_hot() -> bool {
    HOT.load(Ordering::SeqCst)
}

fn emit_pointer(app: &AppHandle, over: bool) {
    if let Err(e) = app.emit_to("widget", "widget://pointer", over) {
        eprintln!("emit widget://pointer: {e}");
    }
}

/// Current playback as the widget last reported it: None = nothing playing, Some(is_playing).
pub fn playing() -> Option<bool> {
    match PLAYING.load(Ordering::SeqCst) {
        1 => Some(false),
        2 => Some(true),
        _ => None,
    }
}

/// Label for the play/pause menu items.
pub fn toggle_label(playing: Option<bool>) -> &'static str {
    if playing == Some(true) {
        "Pause"
    } else {
        "Play"
    }
}

/// Sends a playback command to the widget window, which runs it against Spotify.
pub fn send_player_command(app: &AppHandle, kind: &str) {
    if let Err(e) = app.emit("player://command", serde_json::json!({ "kind": kind })) {
        eprintln!("emit player://command: {e}");
    }
}

/// Builds and shows the menu at the cursor. Must run on the main thread. `from_hook` means the
/// click never reached our process, so Windows would refuse the menu keyboard focus without help.
fn show(app: &AppHandle, from_hook: bool) -> Result<(), String> {
    let Some(win) = app.get_webview_window("widget") else {
        return Ok(());
    };
    #[cfg(windows)]
    if from_hook {
        if let Ok(hwnd) = win.hwnd() {
            hook::take_foreground(hwnd);
        }
    }
    #[cfg(not(windows))]
    let _ = from_hook;
    let err = |e: tauri::Error| e.to_string();
    let (locked, click_through) = settings::read_window_flags(app);
    let playing = playing();
    let toggle = MenuItemBuilder::with_id(ID_TOGGLE, toggle_label(playing))
        .build(app)
        .map_err(err)?;
    let next = MenuItemBuilder::with_id(ID_NEXT, "Next")
        .enabled(playing.is_some())
        .build(app)
        .map_err(err)?;
    let previous = MenuItemBuilder::with_id(ID_PREVIOUS, "Previous")
        .enabled(playing.is_some())
        .build(app)
        .map_err(err)?;
    let lock = MenuItemBuilder::with_id(
        ID_LOCK,
        if locked {
            "Unlock position"
        } else {
            "Lock position"
        },
    )
    .build(app)
    .map_err(err)?;
    let click = CheckMenuItemBuilder::with_id(ID_CLICK, "Click-through")
        .checked(click_through)
        .build(app)
        .map_err(err)?;
    let open = MenuItemBuilder::with_id(ID_SETTINGS, "Settings")
        .build(app)
        .map_err(err)?;
    let sep1 = PredefinedMenuItem::separator(app).map_err(err)?;
    let sep2 = PredefinedMenuItem::separator(app).map_err(err)?;
    let menu = Menu::with_items(
        app,
        &[
            &toggle, &next, &previous, &sep1, &lock, &click, &sep2, &open,
        ],
    )
    .map_err(err)?;
    // Showing the menu activates the widget (Windows requires it); desktop_pin puts it back at
    // the bottom as soon as another window takes the foreground.
    crate::desktop_pin::mark_raised();
    win.popup_menu(&menu).map_err(err)
}

/// Handles clicks on the widget menu's items (other menus are ignored).
pub fn on_menu_event(app: &AppHandle, event: &MenuEvent) {
    let result = match event.id().as_ref() {
        ID_TOGGLE => {
            send_player_command(app, "toggle");
            Ok(())
        }
        ID_NEXT => {
            send_player_command(app, "next");
            Ok(())
        }
        ID_PREVIOUS => {
            send_player_command(app, "previous");
            Ok(())
        }
        ID_LOCK => settings::toggle_window_flag(app, "locked"),
        ID_CLICK => settings::toggle_window_flag(app, "clickThrough"),
        ID_SETTINGS => crate::windows::show_settings(app),
        _ => return,
    };
    if let Err(e) = result {
        eprintln!("widget menu: {e}");
    }
}

/// Opens the widget's right-click menu at the cursor.
#[tauri::command]
pub fn widget_menu(app: AppHandle) -> Result<(), String> {
    show(&app, false)
}

#[derive(Deserialize)]
pub struct CssRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn to_physical(app: &AppHandle, rect: Option<CssRect>) -> Option<Rect> {
    let scale = app
        .get_webview_window("widget")
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0);
    rect.filter(|r| r.w > 0.0 && r.h > 0.0).map(|r| {
        let p = |v: f64| (v * scale).round() as i32;
        (p(r.x), p(r.y), p(r.x + r.w), p(r.y + r.h))
    })
}

/// The widget reports where its visible text is (CSS px, window-relative); null = nothing shown.
#[tauri::command]
pub fn widget_set_hit_rect(app: AppHandle, rect: Option<CssRect>) -> Result<(), String> {
    *HIT.lock().unwrap_or_else(|e| e.into_inner()) = to_physical(&app, rect);
    Ok(())
}

/// The widget reports where its controls and progress bar are; null = none shown.
#[tauri::command]
pub fn widget_set_hot_rect(app: AppHandle, rect: Option<CssRect>) -> Result<(), String> {
    *HOT_RECT.lock().unwrap_or_else(|e| e.into_inner()) = to_physical(&app, rect);
    Ok(())
}

/// The widget reports its playback state, for the Play/Pause labels in the menus.
#[tauri::command]
pub fn widget_set_playing(app: AppHandle, playing: Option<bool>) -> Result<(), String> {
    let code = match playing {
        None => 0,
        Some(false) => 1,
        Some(true) => 2,
    };
    PLAYING.store(code, Ordering::SeqCst);
    crate::tray::sync_playing(&app, playing);
    Ok(())
}

#[cfg(windows)]
mod hook {
    use std::sync::atomic::{AtomicBool, Ordering};

    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetAncestor, GetClassNameW, GetForegroundWindow, GetWindowRect,
        GetWindowThreadProcessId, IsWindowVisible, SetForegroundWindow, SetWindowsHookExW,
        WindowFromPoint, GA_ROOT, HHOOK, MSLLHOOKSTRUCT, WH_MOUSE_LL, WM_MOUSEMOVE, WM_RBUTTONDOWN,
        WM_RBUTTONUP,
    };

    use super::{Rect, APP, CATCH, HIT, HOT, HOT_RECT, OVER};

    /// Makes `hwnd` the foreground window although the user's click was swallowed by the hook:
    /// briefly attach to the current foreground thread's input queue, which Windows allows.
    pub fn take_foreground(hwnd: HWND) {
        // SAFETY: plain Win32 calls on valid handles; the attachment is always undone.
        unsafe {
            let fg = GetForegroundWindow();
            let fg_thread = GetWindowThreadProcessId(fg, None);
            let me = GetCurrentThreadId();
            let attached = fg_thread != 0
                && fg_thread != me
                && AttachThreadInput(me, fg_thread, true).as_bool();
            let _ = SetForegroundWindow(hwnd);
            if attached {
                let _ = AttachThreadInput(me, fg_thread, false);
            }
        }
    }

    /// A right-button press was swallowed; swallow its release too and open the menu then.
    static PENDING: AtomicBool = AtomicBool::new(false);

    /// What is under the pointer, seen from the widget.
    struct Probe {
        /// On the visible text, with only the desktop in front of it (right-clicks are ours).
        on_text: bool,
        /// On the text or the controls, with nothing but the desktop or the widget in front.
        over: bool,
        /// On the controls / progress bar, with only the desktop (or the widget itself) in front.
        on_controls: bool,
    }

    fn inside(rect: Option<Rect>, wr: &RECT, pt: POINT) -> bool {
        rect.is_some_and(|(l, t, r, b)| {
            pt.x >= wr.left + l && pt.x < wr.left + r && pt.y >= wr.top + t && pt.y < wr.top + b
        })
    }

    fn probe(pt: POINT) -> Probe {
        let none = Probe {
            on_text: false,
            over: false,
            on_controls: false,
        };
        let Some(widget) = crate::desktop_pin::widget_hwnd() else {
            return none;
        };
        let hit = *HIT.lock().unwrap_or_else(|e| e.into_inner());
        let hot = *HOT_RECT.lock().unwrap_or_else(|e| e.into_inner());
        let mut wr = RECT::default();
        // SAFETY: valid handle, stack out-pointer.
        if !unsafe { IsWindowVisible(widget) }.as_bool()
            || unsafe { GetWindowRect(widget, &mut wr) }.is_err()
        {
            return none;
        }
        let in_hit = inside(hit, &wr, pt);
        let in_hot = inside(hot, &wr, pt);
        if !in_hit && !in_hot {
            return none;
        }
        // While the widget ignores the mouse, hit-testing sees through it to what is behind; while
        // it takes the mouse (pointer on the controls), hit-testing finds the widget itself.
        // SAFETY: plain queries; buffer is a valid writable slice.
        let (root, class) = unsafe {
            let root = GetAncestor(WindowFromPoint(pt), GA_ROOT);
            let mut buf = [0u16; 64];
            let n = GetClassNameW(root, &mut buf);
            (
                root,
                String::from_utf16_lossy(&buf[..usize::try_from(n).unwrap_or(0)]),
            )
        };
        let desktop = matches!(class.as_str(), "Progman" | "WorkerW");
        let clear = desktop || root == widget;
        Probe {
            on_text: in_hit && desktop,
            over: clear,
            on_controls: in_hot && clear,
        }
    }

    /// Mouse moved: update hover (fades the controls in) and hot (lets clicks reach them).
    fn track(pt: POINT) {
        let p = probe(pt);
        let over = p.over;
        let Some(app) = APP.get() else {
            return;
        };
        if OVER.swap(over, Ordering::SeqCst) != over {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || super::emit_pointer(&handle, over));
        }
        if HOT.swap(p.on_controls, Ordering::SeqCst) != p.on_controls {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || crate::windows::refresh_cursor_mode(&handle));
        }
    }

    unsafe extern "system" fn proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 && CATCH.load(Ordering::SeqCst) {
            let msg = wparam.0 as u32;
            if msg == WM_MOUSEMOVE || msg == WM_RBUTTONDOWN || msg == WM_RBUTTONUP {
                // SAFETY: for WH_MOUSE_LL, lparam points at an MSLLHOOKSTRUCT.
                let info = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
                if msg == WM_MOUSEMOVE {
                    track(info.pt);
                } else if msg == WM_RBUTTONDOWN && probe(info.pt).on_text {
                    PENDING.store(true, Ordering::SeqCst);
                    return LRESULT(1);
                } else if msg == WM_RBUTTONUP && PENDING.swap(false, Ordering::SeqCst) {
                    if let Some(app) = APP.get() {
                        let handle = app.clone();
                        // Never block inside a low-level hook: hand off to the main thread.
                        let _ = app.run_on_main_thread(move || {
                            if let Err(e) = super::show(&handle, true) {
                                eprintln!("widget menu: {e}");
                            }
                        });
                    }
                    return LRESULT(1);
                }
            }
        }
        // SAFETY: forwarding the unmodified hook arguments.
        unsafe { CallNextHookEx(Some(HHOOK::default()), code, wparam, lparam) }
    }

    /// Installs the hook. Call on a thread that pumps messages.
    pub fn install() {
        // SAFETY: proc has the HOOKPROC signature; LL hooks need no module handle.
        if let Err(e) = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(proc), None, 0) } {
            eprintln!("widget menu: mouse hook failed: {e}");
        }
    }
}

/// Installs the mouse hook (call from a thread with a message loop).
#[cfg(windows)]
pub fn install_hook() {
    hook::install();
}

#[cfg(not(windows))]
pub fn install_hook() {}
