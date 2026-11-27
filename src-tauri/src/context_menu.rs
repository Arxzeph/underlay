//! Right-click menu on the widget: Lock/Unlock position, Click-through, Settings.
//!
//! When the widget takes the mouse (unlocked, or click-through off) the webview's `contextmenu`
//! event calls `widget_menu`. When it is click-through, Windows routes the mouse past it, so a
//! low-level mouse hook (installed on the desktop-pin thread, which pumps messages) catches a
//! right-click that lands on the visible lyrics while nothing but the desktop is in front of
//! them, swallows it, and opens the same menu. Right-clicks anywhere else are untouched.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::Deserialize;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuEvent, MenuItemBuilder, PredefinedMenuItem};
use tauri::{AppHandle, Manager};

use crate::settings;

static APP: OnceLock<AppHandle> = OnceLock::new();
/// True while the widget is click-through and showing content: the hook may catch right-clicks.
static CATCH: AtomicBool = AtomicBool::new(false);
/// Visible content of the widget, physical px relative to the window's top-left.
static HIT: Mutex<Option<(i32, i32, i32, i32)>> = Mutex::new(None);

const ID_LOCK: &str = "widget_lock";
const ID_CLICK: &str = "widget_click_through";
const ID_SETTINGS: &str = "widget_settings";

/// Remembers the app handle for the hook (call once in setup).
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

/// Whether the hook should catch right-clicks (widget ignores the mouse and is not hidden).
pub fn set_catching(on: bool) {
    CATCH.store(on, Ordering::SeqCst);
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
    let (locked, click_through) = settings::read_window_flags(app);
    let lock = MenuItemBuilder::with_id(
        ID_LOCK,
        if locked {
            "Unlock position"
        } else {
            "Lock position"
        },
    )
    .build(app)
    .map_err(|e| e.to_string())?;
    let click = CheckMenuItemBuilder::with_id(ID_CLICK, "Click-through")
        .checked(click_through)
        .build(app)
        .map_err(|e| e.to_string())?;
    let open = MenuItemBuilder::with_id(ID_SETTINGS, "Settings")
        .build(app)
        .map_err(|e| e.to_string())?;
    let sep = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let menu = Menu::with_items(app, &[&lock, &click, &sep, &open]).map_err(|e| e.to_string())?;
    // Showing the menu activates the widget (Windows requires it); desktop_pin puts it back at
    // the bottom as soon as another window takes the foreground.
    crate::desktop_pin::mark_raised();
    win.popup_menu(&menu).map_err(|e| e.to_string())
}

/// Handles clicks on the widget menu's items (other menus are ignored).
pub fn on_menu_event(app: &AppHandle, event: &MenuEvent) {
    let result = match event.id().as_ref() {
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

/// The widget reports where its visible text is (CSS px, window-relative); null = nothing shown.
#[tauri::command]
pub fn widget_set_hit_rect(app: AppHandle, rect: Option<CssRect>) -> Result<(), String> {
    let scale = app
        .get_webview_window("widget")
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0);
    let phys = rect.filter(|r| r.w > 0.0 && r.h > 0.0).map(|r| {
        let p = |v: f64| (v * scale).round() as i32;
        (p(r.x), p(r.y), p(r.x + r.w), p(r.y + r.h))
    });
    *HIT.lock().unwrap_or_else(|e| e.into_inner()) = phys;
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
        WindowFromPoint, GA_ROOT, HHOOK, MSLLHOOKSTRUCT, WH_MOUSE_LL, WM_RBUTTONDOWN, WM_RBUTTONUP,
    };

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

    use super::{APP, CATCH, HIT};

    /// A right-button press was swallowed; swallow its release too and open the menu then.
    static PENDING: AtomicBool = AtomicBool::new(false);

    fn root_class(pt: POINT) -> String {
        // SAFETY: plain queries; buffer is a valid writable slice.
        unsafe {
            let root = GetAncestor(WindowFromPoint(pt), GA_ROOT);
            let mut buf = [0u16; 64];
            let n = GetClassNameW(root, &mut buf);
            String::from_utf16_lossy(&buf[..usize::try_from(n).unwrap_or(0)])
        }
    }

    /// True when `pt` is on the widget's visible text and only the desktop is in front of it.
    fn hits_widget(pt: POINT) -> bool {
        let Some(widget) = crate::desktop_pin::widget_hwnd() else {
            return false;
        };
        let Some((l, t, r, b)) = *HIT.lock().unwrap_or_else(|e| e.into_inner()) else {
            return false;
        };
        let mut wr = RECT::default();
        // SAFETY: valid handle, stack out-pointer.
        if !unsafe { IsWindowVisible(widget) }.as_bool()
            || unsafe { GetWindowRect(widget, &mut wr) }.is_err()
        {
            return false;
        }
        let inside =
            pt.x >= wr.left + l && pt.x < wr.left + r && pt.y >= wr.top + t && pt.y < wr.top + b;
        // The widget ignores the mouse, so hit-testing sees through it to what is behind.
        inside && matches!(root_class(pt).as_str(), "Progman" | "WorkerW")
    }

    unsafe extern "system" fn proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 && CATCH.load(Ordering::SeqCst) {
            let msg = wparam.0 as u32;
            if msg == WM_RBUTTONDOWN || msg == WM_RBUTTONUP {
                // SAFETY: for WH_MOUSE_LL, lparam points at an MSLLHOOKSTRUCT.
                let info = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
                if msg == WM_RBUTTONDOWN && hits_widget(info.pt) {
                    PENDING.store(true, Ordering::SeqCst);
                    return LRESULT(1);
                }
                if msg == WM_RBUTTONUP && PENDING.swap(false, Ordering::SeqCst) {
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

/// Installs the right-click hook (call from a thread with a message loop).
#[cfg(windows)]
pub fn install_hook() {
    hook::install();
}

#[cfg(not(windows))]
pub fn install_hook() {}
