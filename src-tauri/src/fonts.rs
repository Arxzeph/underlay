use std::sync::Mutex;

use tauri::{AppHandle, Manager};

/// Cached installed-font family list, filled on first list_fonts call.
#[derive(Default)]
pub struct FontCache(pub Mutex<Option<Vec<String>>>);

/// Enumerates installed font families: sorted case-insensitively, de-duplicated, no '@' vertical fonts.
fn load_families() -> Result<Vec<String>, String> {
    let source = font_kit::source::SystemSource::new();
    let mut families = source
        .all_families()
        .map_err(|e| format!("list families: {e}"))?;
    families.retain(|f| !f.starts_with('@'));
    families.sort_by_key(|f| f.to_lowercase());
    families.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    Ok(families)
}

/// Returns installed font family names, using the cache after the first successful call.
#[tauri::command]
pub async fn list_fonts(app: AppHandle) -> Result<Vec<String>, String> {
    {
        let cache = app.state::<FontCache>();
        let guard = cache.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cached) = guard.as_ref() {
            return Ok(cached.clone());
        }
    }

    let families = tauri::async_runtime::spawn_blocking(load_families)
        .await
        .map_err(|e| format!("font enumeration task failed: {e}"))??;

    let cache = app.state::<FontCache>();
    *cache.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(families.clone());
    Ok(families)
}
