use std::fs;

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

const PRESET_NAME: &str = "Underlay preset";
const PRESET_EXT: &[&str] = &["json"];

/// Shows a native save dialog and writes the preset JSON. Returns the saved path, or None if cancelled.
#[tauri::command]
pub async fn preset_export(
    app: AppHandle,
    json: String,
    suggested_name: String,
) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter(PRESET_NAME, PRESET_EXT)
        .set_file_name(&suggested_name)
        .save_file(move |path| {
            let _ = tx.send(path);
        });
    let picked = rx
        .await
        .map_err(|_| "save dialog closed unexpectedly".to_string())?;
    let Some(file) = picked else {
        return Ok(None);
    };
    let path = file
        .into_path()
        .map_err(|e| format!("invalid save path: {e}"))?;
    fs::write(&path, json.as_bytes())
        .map_err(|e| format!("write preset {}: {e}", path.display()))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Shows a native open dialog and returns the chosen file's contents, or None if cancelled.
#[tauri::command]
pub async fn preset_import(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter(PRESET_NAME, PRESET_EXT)
        .pick_file(move |path| {
            let _ = tx.send(path);
        });
    let picked = rx
        .await
        .map_err(|_| "open dialog closed unexpectedly".to_string())?;
    let Some(file) = picked else {
        return Ok(None);
    };
    let path = file
        .into_path()
        .map_err(|e| format!("invalid open path: {e}"))?;
    let text =
        fs::read_to_string(&path).map_err(|e| format!("read preset {}: {e}", path.display()))?;
    Ok(Some(text))
}
