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

/// Identifier the app shipped under before it was renamed to Underlay.
const LEGACY_IDENTIFIER: &str = "dev.lyric.widget";

/// One-time move from the pre-rename "Lyric" folders: copies settings, window state, Spotify
/// tokens and the lyrics cache when the new folders have none yet. Old files are left in place.
/// Portable builds keep data next to the exe and need nothing.
pub fn migrate_legacy(app: &AppHandle) {
    if portable_root().is_some() {
        return;
    }
    let legacy = |dir: &std::path::Path| dir.parent().map(|p| p.join(LEGACY_IDENTIFIER));
    let copy_file = |from: &std::path::Path, to: &std::path::Path| {
        if to.exists() || !from.is_file() {
            return;
        }
        if let Some(parent) = to.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Err(e) = std::fs::copy(from, to) {
            eprintln!("migrate {}: {e}", from.display());
        }
    };

    if let Ok(cfg) = config_dir(app) {
        if let Some(old) = legacy(&cfg) {
            for f in ["settings.json", "window-state.json"] {
                copy_file(&old.join(f), &cfg.join(f));
            }
        }
    }
    if let Ok(data) = data_dir(app) {
        if let Some(old) = legacy(&data) {
            copy_file(&old.join("tokens.json"), &data.join("tokens.json"));
        }
    }
    if let Ok(cache) = cache_dir(app) {
        if let Some(old) = legacy(&cache) {
            if let Ok(entries) = std::fs::read_dir(old.join("lyrics")) {
                for entry in entries.flatten() {
                    copy_file(&entry.path(), &cache.join("lyrics").join(entry.file_name()));
                }
            }
        }
    }
}
