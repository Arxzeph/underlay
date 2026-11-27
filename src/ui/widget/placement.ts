import { availableMonitors, getCurrentWindow, monitorFromPoint, Window, type Monitor } from "@tauri-apps/api/window";
import { inTauri } from "../../ipc";
import type { ScreenSide } from "../../types";

/** Half-width of the centered band as a fraction of monitor width: center within ±8% reads as "center". */
const CENTER_BAND = 0.08;
/** How far past a band edge (fraction of monitor width) the widget must travel before the side flips. */
const HYSTERESIS = 0.02;
const DEBOUNCE_MS = 120;

/**
 * Side of a monitor that a horizontal center position falls on. Pure; units cancel out, so physical
 * and logical px both work as long as they match. `prev` adds hysteresis around the center band edges.
 */
export function classifySide(centerX: number, monitorX: number, monitorW: number, prev: ScreenSide | null): ScreenSide {
  if (!(monitorW > 0)) return prev ?? "center";
  const rel = (centerX - monitorX) / monitorW - 0.5;
  const raw: ScreenSide = rel < -CENTER_BAND ? "left" : rel > CENTER_BAND ? "right" : "center";
  if (prev === null || raw === prev) return raw;
  // Left and right never share a boundary; only center <-> edge changes need to clear the margin.
  const nearEdge = Math.abs(Math.abs(rel) - CENTER_BAND) < HYSTERESIS;
  if ((raw === "center" || prev === "center") && nearEdge) return prev;
  return raw;
}

function distanceTo(m: Monitor, x: number, y: number): number {
  const dx = Math.max(m.position.x - x, 0, x - (m.position.x + m.size.width));
  const dy = Math.max(m.position.y - y, 0, y - (m.position.y + m.size.height));
  return Math.hypot(dx, dy);
}

/** Monitor containing a physical point, else the nearest one (window center dragged off-screen). */
async function monitorAt(x: number, y: number): Promise<Monitor | null> {
  const hit = await monitorFromPoint(x, y).catch(() => null);
  if (hit && distanceTo(hit, x, y) === 0) return hit;
  const all = await availableMonitors().catch((): Monitor[] => []);
  let best: Monitor | null = hit;
  let bestD = hit ? distanceTo(hit, x, y) : Infinity;
  for (const m of all) {
    const d = distanceTo(m, x, y);
    if (d < bestD) {
      best = m;
      bestD = d;
    }
  }
  return best;
}

/**
 * Watches which side of its monitor a window sits on and calls `onChange` when it changes (and once
 * initially). Defaults to the current window; `opts.label` tracks another window (the settings window
 * follows the widget) and also re-checks whenever this window gains focus. Physical px throughout.
 * No-op outside Tauri. Resolves to an unlisten function.
 */
export async function trackScreenSide(onChange: (side: ScreenSide) => void, opts: { label?: string } = {}): Promise<() => void> {
  if (!inTauri) return () => {};
  const win = opts.label ? await Window.getByLabel(opts.label).catch(() => null) : getCurrentWindow();
  if (!win) return () => {};

  let side: ScreenSide | null = null;
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const evaluate = async () => {
    const id = ++seq;
    try {
      const [pos, size] = await Promise.all([win.outerPosition(), win.outerSize()]);
      const cx = pos.x + size.width / 2;
      const cy = pos.y + size.height / 2;
      const mon = await monitorAt(cx, cy);
      if (stopped || id !== seq || !mon) return;
      const next = classifySide(cx, mon.position.x, mon.size.width, side);
      if (next === side) return;
      side = next;
      onChange(next);
    } catch {
      // Window gone or permission missing: keep the last known side.
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void evaluate(), DEBOUNCE_MS);
  };

  const unlisteners = await Promise.all([
    win.onMoved(schedule).catch(() => () => {}),
    win.onResized(schedule).catch(() => () => {}),
    win.onScaleChanged(schedule).catch(() => () => {}),
  ]);
  const onFocus = () => void evaluate();
  if (opts.label) window.addEventListener("focus", onFocus);
  void evaluate();

  return () => {
    stopped = true;
    clearTimeout(timer);
    if (opts.label) window.removeEventListener("focus", onFocus);
    for (const u of unlisteners) u();
  };
}
