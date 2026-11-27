//! Launch at login. The OS (HKCU Run key via tauri-plugin-autostart) is the single source of truth.

use tauri::AppHandle;
use tauri_plugin_autostart::ManagerExt;

/// Argument the registered Run entry passes so a login launch can be told apart.
pub const LAUNCH_ARG: &str = "--autostart";

/// Whether the app is registered to start at login.
pub fn is_enabled(app: &AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

/// Registers or removes the login entry, then syncs the tray check. Returns the resulting real state.
pub fn set_enabled(app: &AppHandle, enabled: bool) -> Result<bool, String> {
    let manager = app.autolaunch();
    let result = if enabled {
        manager.enable()
    } else {
        manager.disable()
    };
    let outcome = result.map_err(|e| e.to_string());
    // Re-read so the tray and UI reflect reality even when the write failed.
    let actual = is_enabled(app).unwrap_or(false);
    crate::tray::sync_autostart(app, actual);
    outcome.map(|()| actual)
}

/// Startup housekeeping: if enabled, rewrite the entry so it points at the current exe path
/// (covers moved portable folders and reinstalls to another location).
pub fn refresh_path(app: &AppHandle) {
    if is_enabled(app).unwrap_or(false) {
        if let Err(e) = app.autolaunch().enable() {
            eprintln!("autostart refresh: {e}");
        }
    }
}

/// Returns whether launch at login is enabled in the OS.
#[tauri::command]
pub fn autostart_get(app: AppHandle) -> Result<bool, String> {
    is_enabled(&app)
}

/// Enables or disables launch at login; returns the resulting state.
#[tauri::command]
pub fn autostart_set(app: AppHandle, enabled: bool) -> Result<bool, String> {
    set_enabled(&app, enabled)
}
