use tauri::image::Image;
use tauri::menu::{CheckMenuItem, CheckMenuItemBuilder, Menu, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager, Wry};

use crate::settings;

/// Tray check items kept in managed state so settings_save can update their checkmarks.
pub struct TrayItems {
    pub lock: CheckMenuItem<Wry>,
    pub click_through: CheckMenuItem<Wry>,
    pub autostart: CheckMenuItem<Wry>,
}

/// Builds the tray icon and menu, initialized from the stored settings.
pub fn setup(app: &App) -> tauri::Result<()> {
    let handle = app.handle();
    let (locked, click_through) = settings::read_window_flags(handle);

    let settings_item = MenuItemBuilder::with_id("settings", "Settings").build(app)?;
    let lock_item = CheckMenuItemBuilder::with_id("lock", "Lock position")
        .checked(locked)
        .build(app)?;
    let click_item = CheckMenuItemBuilder::with_id("click_through", "Click-through")
        .checked(click_through)
        .build(app)?;
    let autostart_item = CheckMenuItemBuilder::with_id("autostart", "Start with Windows")
        .checked(crate::autostart::is_enabled(handle).unwrap_or(false))
        .build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
    let menu = Menu::with_items(
        app,
        &[
            &settings_item,
            &PredefinedMenuItem::separator(app)?,
            &lock_item,
            &click_item,
            &autostart_item,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )?;

    let icon = Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id("main")
        .tooltip("Underlay")
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "settings" => log_err("open settings", crate::windows::show_settings(app)),
            "lock" => log_err("toggle lock", settings::toggle_window_flag(app, "locked")),
            "click_through" => log_err(
                "toggle click-through",
                settings::toggle_window_flag(app, "clickThrough"),
            ),
            "autostart" => {
                let enabled = crate::autostart::is_enabled(app).unwrap_or(false);
                log_err(
                    "toggle autostart",
                    crate::autostart::set_enabled(app, !enabled).map(|_| ()),
                );
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                log_err(
                    "open settings",
                    crate::windows::show_settings(tray.app_handle()),
                );
            }
        })
        .build(app)?;

    app.manage(TrayItems {
        lock: lock_item,
        click_through: click_item,
        autostart: autostart_item,
    });
    Ok(())
}

/// Updates the tray checkmarks to match the given flags. No-op if the tray was not built.
pub fn sync_checks(app: &AppHandle, locked: bool, click_through: bool) {
    let Some(items) = app.try_state::<TrayItems>() else {
        return;
    };
    log_err(
        "tray lock check",
        items.lock.set_checked(locked).map_err(|e| e.to_string()),
    );
    log_err(
        "tray click-through check",
        items
            .click_through
            .set_checked(click_through)
            .map_err(|e| e.to_string()),
    );
}

/// Updates the tray "Start with Windows" check to the given real state.
pub fn sync_autostart(app: &AppHandle, enabled: bool) {
    let Some(items) = app.try_state::<TrayItems>() else {
        return;
    };
    log_err(
        "tray autostart check",
        items
            .autostart
            .set_checked(enabled)
            .map_err(|e| e.to_string()),
    );
}

fn log_err<T>(what: &str, result: Result<T, String>) {
    if let Err(e) = result {
        eprintln!("{what}: {e}");
    }
}
