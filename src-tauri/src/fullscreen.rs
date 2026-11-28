use std::time::Duration;

use tauri::{AppHandle, Emitter};

const POLL_INTERVAL: Duration = Duration::from_millis(1500);
/// Delay before the first emit, so the frontend listener is registered when the startup value arrives.
const STARTUP_DELAY: Duration = Duration::from_millis(2000);

#[cfg(windows)]
mod imp {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::System::Threading::GetCurrentProcessId;
    use windows::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId,
    };

    /// Window classes that cover the monitor without being a fullscreen app.
    const SHELL_CLASSES: [&str; 3] = ["Progman", "WorkerW", "Shell_TrayWnd"];

    /// True when a fullscreen app/game is in the foreground.
    ///
    /// Windows' notification state is only trusted for exclusive D3D fullscreen and presentation
    /// mode. Its "busy" state also fires while the desktop itself is foreground (Win+D), which
    /// hid the widget exactly when it should show, so "busy" counts only together with a
    /// foreground app window that covers its monitor.
    pub fn is_fullscreen() -> bool {
        if foreground_is_shell_or_own() {
            return false;
        }
        // SAFETY: plain Win32 query with no pointer arguments.
        let state = unsafe { SHQueryUserNotificationState() };
        if let Ok(state) = state {
            if state == QUNS_RUNNING_D3D_FULL_SCREEN || state == QUNS_PRESENTATION_MODE {
                return true;
            }
        }
        foreground_covers_monitor()
    }

    /// The desktop, the taskbar, nothing, or one of our own windows is in the foreground.
    fn foreground_is_shell_or_own() -> bool {
        // SAFETY: handle from the OS and out-pointers to stack locals.
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_invalid() {
                return true;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == GetCurrentProcessId() {
                return true;
            }
            let mut class = [0u16; 256];
            let len = GetClassNameW(hwnd, &mut class);
            len > 0
                && SHELL_CLASSES.contains(
                    &String::from_utf16_lossy(&class[..usize::try_from(len).unwrap_or(0)]).as_str(),
                )
        }
    }

    fn foreground_covers_monitor() -> bool {
        // SAFETY: all calls take handles obtained from the OS in this function and valid
        // out-pointers to stack locals of the correct type.
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_invalid() {
                return false;
            }

            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == GetCurrentProcessId() {
                return false;
            }

            let mut class = [0u16; 256];
            let len = GetClassNameW(hwnd, &mut class);
            if len > 0 {
                let name = String::from_utf16_lossy(&class[..len as usize]);
                if SHELL_CLASSES.contains(&name.as_str()) {
                    return false;
                }
            }

            let mut rect = RECT::default();
            if GetWindowRect(hwnd, &mut rect).is_err() {
                return false;
            }
            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if !GetMonitorInfoW(monitor, &mut info).as_bool() {
                return false;
            }
            let m = info.rcMonitor;
            rect.left <= m.left
                && rect.top <= m.top
                && rect.right >= m.right
                && rect.bottom >= m.bottom
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn is_fullscreen() -> bool {
        false
    }
}

/// Starts the background poll thread. Emits `system://fullscreen` on change and every ~12 s.
pub fn start(app: AppHandle) {
    let spawn = std::thread::Builder::new()
        .name("fullscreen-poll".into())
        .spawn(move || {
            std::thread::sleep(STARTUP_DELAY);
            let mut last: Option<bool> = None;
            let mut ticks: u32 = 0;
            loop {
                let now = imp::is_fullscreen();
                // Re-emit periodically so a window that registered late still converges.
                ticks = ticks.wrapping_add(1);
                if last != Some(now) || ticks.is_multiple_of(8) {
                    last = Some(now);
                    if let Err(e) = app.emit("system://fullscreen", now) {
                        eprintln!("emit system://fullscreen: {e}");
                    }
                }
                std::thread::sleep(POLL_INTERVAL);
            }
        });
    if let Err(e) = spawn {
        eprintln!("could not start fullscreen thread: {e}");
    }
}
