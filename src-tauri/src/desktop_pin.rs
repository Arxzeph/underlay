//! Keeps the widget visible through Win+D (Show Desktop), like a Rainmeter "On Desktop" skin.
//!
//! Approach (A): z-order juggling driven by foreground changes.
//! Win+D makes explorer's desktop window (class `Progman`, or a `WorkerW` that hosts
//! `SHELLDLL_DefView`) the foreground window and minimizes the app windows. A bottom-most widget
//! is then covered by the desktop layer. So a dedicated thread installs an out-of-context
//! `EVENT_SYSTEM_FOREGROUND` hook (plus a 400 ms timer as a safety net for missed events and
//! explorer restarts). While the desktop is foreground the widget is lifted to `HWND_TOPMOST`
//! without activation; as soon as anything else becomes foreground it is dropped back to
//! `HWND_NOTOPMOST` + `HWND_BOTTOM`, i.e. behind normal windows. The desktop is identified by
//! window class on every event, so a restarted explorer (new Progman) needs no re-acquisition.
//! Wallpaper Engine's `WPEDesktopDX11Window` lives under that layer and is never touched.
//!
//! The desktop also becomes foreground when the user merely clicks an empty patch of it while
//! app windows are still open. Raising the widget then would cover those windows, so it is only
//! lifted when no Alt+Tab-style app window (visible, not minimized, not cloaked) overlaps it, and
//! the timer drops it again as soon as one does.
//!
//! Approach (B) (SetParent into Progman/WorkerW) was rejected: it would fight Wallpaper Engine for
//! that layer and child windows break WebView2 transparency and input routing.
//!
//! The widget's z-order is owned here, so `alwaysOnBottom` is not set in tauri.conf.json.

#[cfg(windows)]
mod imp {
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};

    use windows::core::w;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::System::Threading::GetCurrentProcessId;
    use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, EnumWindows, FindWindowExW, GetClassNameW, GetForegroundWindow,
        GetMessageW, GetShellWindow, GetWindow, GetWindowLongPtrW, GetWindowRect,
        GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, SetTimer, SetWindowPos,
        ShowWindow, TranslateMessage, EVENT_SYSTEM_FOREGROUND, GWL_EXSTYLE, GW_OWNER, HWND_BOTTOM,
        HWND_NOTOPMOST, HWND_TOPMOST, MSG, SET_WINDOW_POS_FLAGS, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOSIZE, SWP_SHOWWINDOW, SW_SHOWNOACTIVATE, WINEVENT_OUTOFCONTEXT, WM_TIMER,
        WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    };

    /// Raw HWND of the widget window (0 until `start`).
    static WIDGET: AtomicIsize = AtomicIsize::new(0);
    /// The widget may sit above other windows because one of our windows took the foreground
    /// (its right-click menu, dragging it): drop it to the bottom on the next foreign foreground.
    static RAISED: AtomicBool = AtomicBool::new(false);
    /// The last foreground that was not a shell surface was the desktop (Show Desktop is active,
    /// or the user is working on the desktop): shell surfaces in front keep the widget lifted.
    static DESKTOP_MODE: AtomicBool = AtomicBool::new(false);
    /// Whether the widget should currently be lifted above the desktop (the decision; the window
    /// itself is checked against it on every evaluation).
    static WANT_PINNED: AtomicBool = AtomicBool::new(false);

    pub fn mark_raised() {
        RAISED.store(true, Ordering::SeqCst);
    }

    const KEEP: SET_WINDOW_POS_FLAGS =
        SET_WINDOW_POS_FLAGS(SWP_NOACTIVATE.0 | SWP_NOMOVE.0 | SWP_NOSIZE.0);

    pub fn widget() -> Option<HWND> {
        let raw = WIDGET.load(Ordering::SeqCst);
        if raw == 0 {
            return None;
        }
        let hwnd = HWND(raw as *mut _);
        // SAFETY: IsWindow accepts any handle value.
        unsafe { IsWindow(Some(hwnd)) }.as_bool().then_some(hwnd)
    }

    fn class_of(hwnd: HWND) -> String {
        let mut buf = [0u16; 64];
        // SAFETY: buf is a valid writable slice.
        let len = unsafe { GetClassNameW(hwnd, &mut buf) };
        String::from_utf16_lossy(&buf[..usize::try_from(len).unwrap_or(0)])
    }

    /// True for explorer's desktop layer: Progman, or a WorkerW containing SHELLDLL_DefView.
    fn is_desktop(hwnd: HWND) -> bool {
        match class_of(hwnd).as_str() {
            "Progman" => true,
            // SAFETY: plain child lookup on a handle we just got from the OS.
            "WorkerW" => unsafe {
                FindWindowExW(Some(hwnd), None, w!("SHELLDLL_DefView"), None).is_ok()
            },
            _ => false,
        }
    }

    /// True when a real app window (one Alt+Tab would show) is visible and overlaps the widget.
    fn covered(widget: HWND) -> bool {
        struct Probe {
            widget: HWND,
            area: RECT,
            pid: u32,
            hit: bool,
        }

        unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
            // SAFETY: lparam is the &mut Probe passed to EnumWindows below, alive for the call.
            let probe = unsafe { &mut *(lparam.0 as *mut Probe) };
            if hwnd == probe.widget || !is_app_window(hwnd, probe.pid) {
                return true.into();
            }
            let mut r = RECT::default();
            // SAFETY: valid handle from EnumWindows and a stack out-pointer.
            if unsafe { GetWindowRect(hwnd, &mut r) }.is_err() {
                return true.into();
            }
            let a = probe.area;
            if r.left < a.right && r.right > a.left && r.top < a.bottom && r.bottom > a.top {
                probe.hit = true;
                return false.into();
            }
            true.into()
        }

        let mut area = RECT::default();
        // SAFETY: valid handle and stack out-pointer.
        if unsafe { GetWindowRect(widget, &mut area) }.is_err() {
            return false;
        }
        let mut probe = Probe {
            widget,
            area,
            // SAFETY: no arguments.
            pid: unsafe { GetCurrentProcessId() },
            hit: false,
        };
        // SAFETY: the callback only dereferences `probe` during this synchronous call.
        let _ = unsafe { EnumWindows(Some(visit), LPARAM(&mut probe as *mut Probe as isize)) };
        probe.hit
    }

    /// Visible, non-minimized, non-cloaked top-level window of another process that Alt+Tab lists.
    fn is_app_window(hwnd: HWND, own_pid: u32) -> bool {
        // SAFETY: plain queries on a handle from EnumWindows, with stack out-pointers.
        unsafe {
            if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
                return false;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == own_pid {
                return false;
            }
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            if ex & WS_EX_TOOLWINDOW.0 != 0 || ex & WS_EX_NOACTIVATE.0 != 0 {
                return false;
            }
            let owned = GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.is_invalid());
            if owned && ex & WS_EX_APPWINDOW.0 == 0 {
                return false;
            }
            let mut cloaked = 0u32;
            let got = DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                (&mut cloaked as *mut u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
            if got.is_ok() && cloaked != 0 {
                return false;
            }
            !matches!(
                class_of(hwnd).as_str(),
                "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
            )
        }
    }

    /// Whether the widget really is lifted. Read from the window itself every time: a cached flag
    /// went stale when something else cleared the topmost bit, and Win+D then never lifted it again.
    fn is_topmost(widget: HWND) -> bool {
        // SAFETY: plain style query on a valid handle.
        let ex = unsafe { GetWindowLongPtrW(widget, GWL_EXSTYLE) } as u32;
        ex & WS_EX_TOPMOST.0 != 0
    }

    fn pin(widget: HWND) {
        // SAFETY: valid window handle, no pointers.
        unsafe {
            if IsIconic(widget).as_bool() {
                let _ = ShowWindow(widget, SW_SHOWNOACTIVATE);
            }
            let flags = SET_WINDOW_POS_FLAGS(KEEP.0 | SWP_SHOWWINDOW.0);
            let r = SetWindowPos(widget, Some(HWND_TOPMOST), 0, 0, 0, 0, flags);
            if let Err(e) = r {
                eprintln!("desktop-pin: raise failed: {e}");
            }
        }
    }

    fn unpin(widget: HWND) {
        // SAFETY: valid window handle, no pointers.
        unsafe {
            if IsIconic(widget).as_bool() {
                let _ = ShowWindow(widget, SW_SHOWNOACTIVATE);
            }
            let _ = SetWindowPos(widget, Some(HWND_NOTOPMOST), 0, 0, 0, 0, KEEP);
            let _ = SetWindowPos(widget, Some(HWND_BOTTOM), 0, 0, 0, 0, KEEP);
        }
    }

    /// Taskbar, Start, search, tray and notification flyouts, Alt+Tab, menus: shell surfaces that
    /// take the foreground without ending Show Desktop. `pid` is the window's process.
    fn is_shell_surface(hwnd: HWND, pid: u32) -> bool {
        const SHELL_CLASSES: [&str; 11] = [
            "Shell_TrayWnd",
            "Shell_SecondaryTrayWnd",
            "NotifyIconOverflowWindow",
            "TopLevelWindowForOverflowXamlIsland",
            "Windows.UI.Core.CoreWindow",
            "XamlExplorerHostIslandWindow",
            "Xaml_WindowedPopupClass",
            "MultitaskingViewFrame",
            "ForegroundStaging",
            "TaskListThumbnailWnd",
            "#32768",
        ];
        if SHELL_CLASSES.contains(&class_of(hwnd).as_str()) {
            return true;
        }
        // Other explorer.exe windows that are not File Explorer windows (desktop menus and such).
        // SAFETY: plain queries; GetShellWindow returns the desktop window or null.
        let shell = unsafe { GetShellWindow() };
        let mut shell_pid = 0u32;
        if !shell.is_invalid() {
            // SAFETY: valid out-pointer to a stack local.
            unsafe { GetWindowThreadProcessId(shell, Some(&mut shell_pid)) };
        }
        shell_pid != 0 && pid == shell_pid && !is_app_window(hwnd, 0)
    }

    /// Makes the window match the wanted state. Compared against the real window every time:
    /// other code paths (the cursor-mode switch used by the hover controls rewrites the extended
    /// style) can silently change it, so a cached "pinned" flag went stale.
    fn enforce(widget: HWND, want_pinned: bool) {
        WANT_PINNED.store(want_pinned, Ordering::SeqCst);
        // SAFETY: valid handle.
        let iconic = unsafe { IsIconic(widget) }.as_bool();
        let actual = is_topmost(widget);
        if want_pinned && (!actual || iconic) {
            pin(widget);
        } else if !want_pinned && (actual || iconic) {
            unpin(widget);
        }
    }

    /// Re-applies the wanted state unconditionally, after something else rewrote the window's
    /// styles (the topmost bit may then no longer reflect the window's real z-order band).
    pub fn reassert() {
        if let Some(widget) = widget() {
            if WANT_PINNED.load(Ordering::SeqCst) {
                pin(widget);
            } else {
                unpin(widget);
            }
        }
    }

    /// Lifted over the desktop layer unless an app window overlaps the widget.
    fn want_over_desktop(widget: HWND) -> bool {
        // A plain click on the desktop with windows still open: stay behind them.
        !covered(widget)
    }

    /// Re-evaluates the z-order from the current foreground window.
    fn evaluate() {
        let Some(widget) = widget() else { return };
        let keep = WANT_PINNED.load(Ordering::SeqCst);
        // SAFETY: plain queries with a valid out-pointer.
        let fg = unsafe { GetForegroundWindow() };
        if fg.is_invalid() {
            // Nothing in front (e.g. a shell flyout just closed): keep showing over the desktop.
            let want = if DESKTOP_MODE.load(Ordering::SeqCst) {
                want_over_desktop(widget)
            } else {
                keep
            };
            enforce(widget, want);
            return;
        }
        if is_desktop(fg) {
            DESKTOP_MODE.store(true, Ordering::SeqCst);
            enforce(widget, want_over_desktop(widget));
            return;
        }
        let mut pid = 0u32;
        // SAFETY: valid out-pointer to a stack local.
        unsafe { GetWindowThreadProcessId(fg, Some(&mut pid)) };
        // Own windows (dragging the unlocked widget, its menu, settings, its controls): keep the
        // current state, but the widget may have been raised: re-bottom it once focus moves on.
        if pid == unsafe { GetCurrentProcessId() } {
            RAISED.store(true, Ordering::SeqCst);
            // Win+D pressed again while the widget was the active window: Windows restores the
            // apps and hands the widget the foreground. It must not stay above those apps.
            let want = keep && !covered(widget);
            if !want {
                DESKTOP_MODE.store(false, Ordering::SeqCst);
            }
            enforce(widget, want);
            return;
        }
        // The taskbar, Start or a tray flyout after Win+D: the desktop layer is still raised, so
        // dropping the widget to the bottom would hide it behind the desktop.
        if is_shell_surface(fg, pid) {
            let want = if DESKTOP_MODE.load(Ordering::SeqCst) {
                want_over_desktop(widget)
            } else {
                keep
            };
            enforce(widget, want);
            return;
        }
        // A real app window: behind it. After our own windows raised the widget, re-bottom it.
        DESKTOP_MODE.store(false, Ordering::SeqCst);
        if RAISED.swap(false, Ordering::SeqCst) {
            unpin(widget);
        }
        enforce(widget, false);
    }

    unsafe extern "system" fn on_foreground(
        _hook: HWINEVENTHOOK,
        _event: u32,
        _hwnd: HWND,
        _id_object: i32,
        _id_child: i32,
        _thread: u32,
        _time: u32,
    ) {
        evaluate();
    }

    /// Starts the hook thread for the widget's HWND and puts it at the bottom initially.
    pub fn start(hwnd: isize) {
        WIDGET.store(hwnd, Ordering::SeqCst);
        let spawn = std::thread::Builder::new()
            .name("desktop-pin".into())
            .spawn(|| {
                // SAFETY: the hook callback has the WINEVENTPROC signature; this thread pumps
                // messages below, which out-of-context hooks require.
                unsafe {
                    let hook = SetWinEventHook(
                        EVENT_SYSTEM_FOREGROUND,
                        EVENT_SYSTEM_FOREGROUND,
                        None,
                        Some(on_foreground),
                        0,
                        0,
                        WINEVENT_OUTOFCONTEXT,
                    );
                    if hook.is_invalid() {
                        eprintln!("desktop-pin: SetWinEventHook failed");
                    }
                    SetTimer(None, 0, 400, None);
                    crate::context_menu::install_hook();
                    if let Some(w) = widget() {
                        unpin(w);
                    }
                    evaluate();
                    let mut msg = MSG::default();
                    while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                        if msg.message == WM_TIMER {
                            evaluate();
                        }
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
            });
        if let Err(e) = spawn {
            eprintln!("could not start desktop-pin thread: {e}");
        }
    }
}

/// Starts keeping the widget visible over the desktop during Show Desktop.
#[cfg(windows)]
pub fn start(hwnd: isize) {
    imp::start(hwnd);
}

/// No-op off Windows.
#[cfg(not(windows))]
pub fn start(_hwnd: isize) {}

/// The widget's HWND once `start` ran and while it is still a window.
#[cfg(windows)]
pub fn widget_hwnd() -> Option<windows::Win32::Foundation::HWND> {
    imp::widget()
}

/// Re-applies the widget's wanted z-order after its window styles were changed elsewhere.
#[cfg(windows)]
pub fn reassert() {
    imp::reassert();
}

#[cfg(not(windows))]
pub fn reassert() {}

/// Notes that the widget may have been lifted above other windows by one of our own actions.
#[cfg(windows)]
pub fn mark_raised() {
    imp::mark_raised();
}

#[cfg(not(windows))]
pub fn mark_raised() {}
