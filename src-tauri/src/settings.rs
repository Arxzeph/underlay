use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

/// Serializes settings writes so concurrent saves cannot interleave on the shared tmp file.
static SAVE_LOCK: Mutex<()> = Mutex::new(());

/// Path of settings.json inside the app config dir.
pub fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("config dir unavailable: {e}"))?;
    Ok(dir.join("settings.json"))
}

/// Writes `data` to `path` via a sibling tmp file and a rename, creating parent dirs as needed.
pub fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, data).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    fs::rename(&tmp, path).map_err(|e| format!("rename to {}: {e}", path.display()))?;
    Ok(())
}

/// Reads the raw settings JSON, or None when no file exists yet.
pub fn read_raw(app: &AppHandle) -> Result<Option<String>, String> {
    let path = settings_path(app)?;
    match fs::read_to_string(&path) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("read settings: {e}")),
    }
}

/// Reads a boolean from `window.<key>` of a settings value, falling back to `default`.
fn window_flag(value: &Value, key: &str, default: bool) -> bool {
    value
        .get("window")
        .and_then(|w| w.get(key))
        .and_then(Value::as_bool)
        .unwrap_or(default)
}

/// Returns (locked, clickThrough) from the stored settings; both default to true.
pub fn read_window_flags(app: &AppHandle) -> (bool, bool) {
    let raw = match read_raw(app) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("settings: {e}");
            None
        }
    };
    match raw.as_deref().map(serde_json::from_str::<Value>) {
        Some(Ok(v)) => (
            window_flag(&v, "locked", true),
            window_flag(&v, "clickThrough", true),
        ),
        Some(Err(e)) => {
            eprintln!("settings: invalid JSON, using defaults: {e}");
            (true, true)
        }
        None => (true, true),
    }
}

/// Validates, persists atomically, applies window flags and tray checks, and broadcasts the change.
pub fn save(app: &AppHandle, json: &str) -> Result<(), String> {
    let value: Value =
        serde_json::from_str(json).map_err(|e| format!("invalid settings JSON: {e}"))?;
    if !value.is_object() {
        return Err("settings must be a JSON object".into());
    }
    let locked = window_flag(&value, "locked", true);
    let click_through = window_flag(&value, "clickThrough", true);

    {
        let _guard = SAVE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        write_atomic(&settings_path(app)?, json.as_bytes())?;
    }

    crate::windows::set_window_flags(app, locked, click_through);
    crate::tray::sync_checks(app, locked, click_through);
    if let Err(e) = app.emit("settings://changed", json.to_string()) {
        eprintln!("emit settings://changed: {e}");
    }
    Ok(())
}

/// Flips `window.<key>` in the stored settings and saves through the same path as settings_save.
/// Refuses to overwrite a corrupt settings file, so user data is never discarded.
pub fn toggle_window_flag(app: &AppHandle, key: &str) -> Result<(), String> {
    let mut value: Value = match read_raw(app)? {
        Some(text) => serde_json::from_str(&text)
            .map_err(|e| format!("settings file is not valid JSON, not overwriting: {e}"))?,
        None => json!({}),
    };
    if !value.is_object() {
        return Err("settings file is not a JSON object, not overwriting".into());
    }
    let obj = value.as_object_mut().ok_or("settings is not an object")?;
    let window = obj.entry("window").or_insert_with(|| json!({}));
    if !window.is_object() {
        *window = json!({});
    }
    let current = window.get(key).and_then(Value::as_bool).unwrap_or(true);
    window[key] = Value::Bool(!current);
    let text = serde_json::to_string(&value).map_err(|e| e.to_string())?;
    save(app, &text)
}

/// Returns the raw settings JSON, or null when no file exists yet.
#[tauri::command]
pub fn settings_load(app: AppHandle) -> Result<Option<String>, String> {
    read_raw(&app)
}

/// Persists the settings JSON atomically and applies window flags, tray checks, and the change event.
#[tauri::command]
pub fn settings_save(app: AppHandle, json: String) -> Result<(), String> {
    save(&app, &json)
}
