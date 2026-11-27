//! Storage locations. Installed builds use the per-user app dirs; a portable build (a file named
//! `portable` next to the executable) keeps everything in `<exe dir>/data/`.

use std::path::PathBuf;
use std::sync::OnceLock;

use tauri::{AppHandle, Manager};

/// Name of the marker file that switches the app into portable mode.
const PORTABLE_MARKER: &str = "portable";

/// `<exe dir>/data` when running portable, else None. Resolved once per process.
pub fn portable_root() -> Option<&'static PathBuf> {
    static ROOT: OnceLock<Option<PathBuf>> = OnceLock::new();
    ROOT.get_or_init(|| {
        let exe = std::env::current_exe().ok()?;
        let dir = exe.parent()?;
        dir.join(PORTABLE_MARKER)
            .is_file()
            .then(|| dir.join("data"))
    })
    .as_ref()
}

/// Must run before any webview exists: points WebView2's profile into the portable folder.
pub fn init_portable_webview() {
    if let Some(root) = portable_root() {
        // SAFETY: called at the start of run(), before Tauri spawns any thread.
        unsafe { std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", root.join("webview")) };
    }
}

/// Settings and window state.
pub fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    match portable_root() {
        Some(root) => Ok(root.clone()),
        None => app
            .path()
            .app_config_dir()
            .map_err(|e| format!("config dir unavailable: {e}")),
    }
}

/// Spotify tokens.
pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    match portable_root() {
        Some(root) => Ok(root.clone()),
        None => app
            .path()
            .app_data_dir()
            .map_err(|e| format!("data dir unavailable: {e}")),
    }
}

/// Lyrics cache.
pub fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    match portable_root() {
        Some(root) => Ok(root.join("cache")),
        None => app
            .path()
            .app_cache_dir()
            .map_err(|e| format!("cache dir unavailable: {e}")),
    }
}
