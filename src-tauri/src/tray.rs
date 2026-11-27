use tauri::image::Image;
use tauri::menu::{
    CheckMenuItem, CheckMenuItemBuilder, Menu, MenuItem, MenuItemBuilder, PredefinedMenuItem,
};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager, Wry};

use crate::settings;

/// Tray items kept in managed state so their checkmarks and labels can follow the app's state.
pub struct TrayItems {
    pub toggle: MenuItem<Wry>,
    pub next: MenuItem<Wry>,
    pub previous: MenuItem<Wry>,
    pub lock: CheckMenuItem<Wry>,
    pub click_through: CheckMenuItem<Wry>,
    pub autostart: CheckMenuItem<Wry>,
}

/// Builds the tray icon and menu, initialized from the stored settings.
pub fn setup(app: &App) -> tauri::Result<()> {
    let handle = app.handle();
    let (locked, click_through) = settings::read_window_flags(handle);

    let settings_item = MenuItemBuilder::with_id("settings", "Settings").build(app)?;
    // Playback follows widget_set_playing; nothing is known to be playing at startup.
    let toggle_item = MenuItemBuilder::with_id("player_toggle", "Play").build(app)?;
    let next_item = MenuItemBuilder::with_id("player_next", "Next")
        .enabled(false)
        .build(app)?;
    let previous_item = MenuItemBuilder::with_id("player_previous", "Previous")
        .enabled(false)
        .build(app)?;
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
            &toggle_item,
            &next_item,
            &previous_item,
            &PredefinedMenuItem::separator(app)?,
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
            "player_toggle" => crate::context_menu::send_player_command(app, "toggle"),
            "player_next" => crate::context_menu::send_player_command(app, "next"),
            "player_previous" => crate::context_menu::send_player_command(app, "previous"),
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
        toggle: toggle_item,
        next: next_item,
        previous: previous_item,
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

/// Updates the tray playback items: Play/Pause label, Next/Previous enabled while a track is loaded.
pub fn sync_playing(app: &AppHandle, playing: Option<bool>) {
    let Some(items) = app.try_state::<TrayItems>() else {
        return;
    };
    let label = crate::context_menu::toggle_label(playing);
    log_err(
        "tray play/pause",
        items.toggle.set_text(label).map_err(|e| e.to_string()),
    );
    for item in [&items.next, &items.previous] {
        log_err(
            "tray next/previous",
            item.set_enabled(playing.is_some())
                .map_err(|e| e.to_string()),
        );
    }
}
