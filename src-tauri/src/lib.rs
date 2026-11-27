mod auth;
mod autostart;
mod cache;
mod context_menu;
mod desktop_pin;
mod fonts;
mod fullscreen;
mod paths;
mod presets;
mod settings;
mod tray;
mod wallpaper;
mod windows;

use tauri::WindowEvent;

/// Builds and runs the Tauri application.
pub fn run() {
    paths::init_portable_webview();
    tauri::Builder::default()
        // Must be registered first so a second launch is intercepted before other plugins start.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Err(e) = windows::show_settings(app) {
                eprintln!("single-instance: {e}");
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![autostart::LAUNCH_ARG]),
        ))
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(auth::AuthState::default())
        .manage(windows::WidgetFlags::default())
        .manage(fonts::FontCache::default())
        .invoke_handler(tauri::generate_handler![
            settings::settings_load,
            settings::settings_save,
            autostart::autostart_get,
            autostart::autostart_set,
            auth::spotify_login,
            auth::spotify_token,
            auth::spotify_logout,
            auth::spotify_can_control,
            cache::cache_read,
            cache::cache_write,
            fonts::list_fonts,
            windows::open_settings,
            windows::widget_set_hidden,
            presets::preset_export,
            presets::preset_import,
            wallpaper::desktop_backdrop,
            context_menu::widget_menu,
            context_menu::widget_set_hit_rect,
            context_menu::widget_set_hot_rect,
            context_menu::widget_set_playing,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            // Before anything reads settings: bring data over from the pre-rename folders.
            paths::migrate_legacy(&handle);
            context_menu::init(&handle);
            // Login launches (--autostart) need no special casing: settings starts hidden anyway.
            autostart::refresh_path(&handle);
            tray::setup(app)?;
            windows::restore_widget(&handle);
            fullscreen::start(handle);
            Ok(())
        })
        .on_menu_event(|app, event| context_menu::on_menu_event(app, &event))
        .on_window_event(|window, event: &WindowEvent| windows::on_window_event(window, event))
        .run(tauri::generate_context!())
        .expect("error while running Underlay");
}
