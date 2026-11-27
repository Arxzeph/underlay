import { call, inTauri } from "../../ipc";
import type { DesktopBackdrop } from "../../types";

/**
 * Paints a snapshot of the real desktop behind the preview at 1:1 desktop scale, positioned so
 * the patch behind the widget sits behind the preview stage. Near the screen edges the position
 * is clamped so the snapshot always covers the preview instead of leaving an empty band.
 * `onShot` receives every fresh snapshot (the widget rect on it tells which side of the screen it is on).
 */
export function mountWallpaper(
  backdrop: HTMLElement,
  preview: HTMLElement,
  stage: HTMLElement,
  onShot?: (shot: DesktopBackdrop) => void,
): void {
  if (!inTauri) return;
  let shot: DesktopBackdrop | null = null;
  let busy = false;

  const layout = () => {
    if (!shot) return;
    const { desktop: d, widget: w } = shot;
    const pr = preview.getBoundingClientRect();
    const sr = stage.getBoundingClientRect();
    // Stage center in preview coordinates vs widget center in snapshot coordinates.
    const px = sr.left - pr.left + sr.width / 2;
    const py = sr.top - pr.top + sr.height / 2;
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    const x = clamp(px - (w.x + w.w / 2), Math.min(0, pr.width - d.w), 0);
    const y = clamp(py - (w.y + w.h / 2), Math.min(0, pr.height - d.h), 0);
    backdrop.style.backgroundSize = `${d.w.toFixed(1)}px ${d.h.toFixed(1)}px`;
    backdrop.style.backgroundPosition = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
  };

  const refresh = async () => {
    if (busy) return;
    busy = true;
    try {
      const next = await call("desktop_backdrop", {});
      if (next) {
        const img = new Image();
        img.src = next.dataUrl;
        await img.decode();
        shot = next;
        backdrop.style.backgroundImage = `url("${next.dataUrl}")`;
        layout();
        onShot?.(next);
      }
    } catch {
      // Capture unavailable: the neutral backdrop stays.
    } finally {
      busy = false;
    }
  };

  new ResizeObserver(layout).observe(preview);
  // The wallpaper or the widget's position may change while settings sits hidden in the tray.
  window.addEventListener("focus", () => void refresh());
  void refresh();
}
