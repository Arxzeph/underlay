use std::fs;
use std::io::ErrorKind;
use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use crate::settings::write_atomic;

const MAX_KEY_LEN: usize = 120;

/// Maps an arbitrary cache key to a safe file stem: [A-Za-z0-9._-], at most 120 chars.
pub fn sanitize(key: &str) -> String {
    let s: String = key
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .take(MAX_KEY_LEN)
        .collect();
    if s.is_empty() {
        "_".to_string()
    } else {
        s
    }
}

fn entry_path(app: &AppHandle, key: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("cache dir unavailable: {e}"))?;
    Ok(dir.join("lyrics").join(format!("{}.json", sanitize(key))))
}

/// Reads a cached value, or None if absent.
#[tauri::command]
pub fn cache_read(app: AppHandle, key: String) -> Result<Option<String>, String> {
    let path = entry_path(&app, &key)?;
    match fs::read_to_string(&path) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("cache read {}: {e}", path.display())),
    }
}

/// Writes a cached value atomically.
#[tauri::command]
pub fn cache_write(app: AppHandle, key: String, value: String) -> Result<(), String> {
    let path = entry_path(&app, &key)?;
    write_atomic(&path, value.as_bytes())
}
