//! Snapshot of the desktop layer (wallpaper + icons, without any app windows) plus the widget's
//! position on it, so the settings preview can show lyrics over the exact patch of desktop that
//! sits behind the widget.
//!
//! The desktop is captured with PrintWindow(PW_RENDERFULLCONTENT) on `Progman`, which returns the
//! DWM-composited content. That covers static wallpapers, slideshows and live wallpaper engines
//! (Wallpaper Engine, Lively) alike, in whatever fit mode the user picked.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Manager};

#[derive(Serialize, Clone, Copy)]
pub struct LogicalRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopBackdrop {
    /// JPEG of the whole desktop layer.
    data_url: String,
    /// Captured desktop rect in logical px (virtual-screen coordinates).
    desktop: LogicalRect,
    /// Widget rect in logical px, relative to the captured desktop's top-left.
    widget: LogicalRect,
}

/// Captures the desktop layer. Returns None when capture is unavailable.
#[tauri::command]
pub async fn desktop_backdrop(app: AppHandle) -> Result<Option<DesktopBackdrop>, String> {
    let Some(win) = app.get_webview_window("widget") else {
        return Ok(None);
    };
    let scale = win.scale_factor().map_err(|e| e.to_string())?;
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let size = win.outer_size().map_err(|e| e.to_string())?;

    let shot = tauri::async_runtime::spawn_blocking(imp::capture_desktop)
        .await
        .map_err(|e| e.to_string())?;
    let Some(shot) = shot else { return Ok(None) };

    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 85)
        .encode(&shot.rgb, shot.w, shot.h, image::ExtendedColorType::Rgb8)
        .map_err(|e| format!("encode desktop snapshot: {e}"))?;

    let l = |v: f64| v / scale;
    Ok(Some(DesktopBackdrop {
        data_url: format!("data:image/jpeg;base64,{}", STANDARD.encode(&jpeg)),
        desktop: LogicalRect {
            x: l(f64::from(shot.x)),
            y: l(f64::from(shot.y)),
            w: l(f64::from(shot.w)),
            h: l(f64::from(shot.h)),
        },
        widget: LogicalRect {
            x: l(f64::from(pos.x - shot.x)),
            y: l(f64::from(pos.y - shot.y)),
            w: l(f64::from(size.width)),
            h: l(f64::from(size.height)),
        },
    }))
}

struct Shot {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    rgb: Vec<u8>,
}

#[cfg(windows)]
mod imp {
    use super::Shot;
    use windows::core::w;
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
    use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, GetWindowRect};

    /// PW_RENDERFULLCONTENT: ask DWM for the composited content (needed for DirectX surfaces).
    const PW_RENDERFULLCONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(2);

    pub fn capture_desktop() -> Option<Shot> {
        // SAFETY: every GDI object created here is released before returning; buffers are sized
        // from the same width/height passed to GetDIBits.
        unsafe {
            let hwnd = FindWindowW(w!("Progman"), None).ok()?;
            let mut r = RECT::default();
            GetWindowRect(hwnd, &mut r).ok()?;
            let (w, h) = (r.right - r.left, r.bottom - r.top);
            if w <= 0 || h <= 0 {
                return None;
            }

            let screen = GetDC(None);
            let mem = CreateCompatibleDC(Some(screen));
            let bmp = CreateCompatibleBitmap(screen, w, h);
            let old = SelectObject(mem, bmp.into());
            let printed = PrintWindow(hwnd, mem, PW_RENDERFULLCONTENT).as_bool();

            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h, // top-down rows
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bgra = vec![0u8; (w as usize) * (h as usize) * 4];
            let rows = GetDIBits(
                mem,
                bmp,
                0,
                h as u32,
                Some(bgra.as_mut_ptr().cast()),
                &mut info,
                DIB_RGB_COLORS,
            );

            SelectObject(mem, old);
            let _ = DeleteObject(bmp.into());
            let _ = DeleteDC(mem);
            ReleaseDC(None, screen);

            if !printed || rows != h {
                return None;
            }
            let rgb: Vec<u8> = bgra
                .as_chunks::<4>()
                .0
                .iter()
                .flat_map(|p| [p[2], p[1], p[0]])
                .collect();
            // A failed composition comes back as one flat color; treat that as "no capture".
            let first = [rgb[0], rgb[1], rgb[2]];
            if rgb
                .as_chunks::<3>()
                .0
                .iter()
                .step_by(997)
                .all(|p| *p == first)
            {
                return None;
            }
            Some(Shot {
                x: r.left,
                y: r.top,
                w: w as u32,
                h: h as u32,
                rgb,
            })
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn capture_desktop() -> Option<super::Shot> {
        None
    }
}
