import { createCore } from "./core";
import { createRenderer } from "./ui";
import { trackScreenSide } from "./ui/widget/placement";
import { loadSettings, parseSettings } from "./settings";
import { call, onEvent, emitEvent } from "./ipc";
import type { Settings } from "./types";

/**
 * Reports the area covered by visible text (twice a second, only when it changes), so a
 * right-click there opens the widget menu even while the widget is click-through.
 */
function reportHitArea(): void {
  const range = document.createRange();
  let last = "";
  const measure = () => {
    let l = Infinity;
    let t = Infinity;
    let r = -Infinity;
    let b = -Infinity;
    const els = document.querySelectorAll<HTMLElement>(".lw-text, .lw-sub, .lw-state, .lw-state-sub, .lw-meta");
    for (const el of els) {
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      range.selectNodeContents(el);
      const rect = el.classList.contains("lw-meta") ? el.getBoundingClientRect() : range.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      l = Math.min(l, rect.left);
      t = Math.min(t, rect.top);
      r = Math.max(r, rect.right);
      b = Math.max(b, rect.bottom);
    }
    const pad = 6;
    const rect =
      r > l && b > t
        ? {
            x: Math.max(0, Math.floor(l - pad)),
            y: Math.max(0, Math.floor(t - pad)),
            w: Math.ceil(Math.min(innerWidth, r + pad) - Math.max(0, l - pad)),
            h: Math.ceil(Math.min(innerHeight, b + pad) - Math.max(0, t - pad)),
          }
        : null;
    const key = rect ? `${rect.x >> 2},${rect.y >> 2},${rect.w >> 2},${rect.h >> 2}` : "none";
    if (key === last) return;
    last = key;
    void call("widget_set_hit_rect", { rect });
  };
  setInterval(measure, 500);
  measure();
}

async function main() {
  const root = document.getElementById("app")!;
  let settings: Settings = await loadSettings();

  const clientId = import.meta.env.VITE_SPOTIFY_CLIENT_ID as string;
  const core = createCore({ clientId });
  const applyCoreSettings = (s: Settings) => {
    core.setOffset(s.behavior.offsetMs);
    core.setTranslation({
      translation: s.content.translation,
      romanization: s.content.romanization,
      targetLang: s.content.translationLang,
    });
  };
  applyCoreSettings(settings);

  const renderer = createRenderer(root, core, settings, { preview: false });
  renderer.setEditMode(!settings.window.locked);
  // Text hugs the screen edge the widget sits nearest (when display.followScreenSide is on).
  void trackScreenSide((side) => renderer.setScreenSide(side));

  let fullscreen = false;
  let hidden: boolean | null = null;
  const updateVisibility = () => {
    const snap = core.getSnapshot();
    const idle = !snap.playback.track || !snap.playback.isPlaying;
    const next =
      settings.window.locked &&
      ((settings.behavior.hideWhenIdle && idle && snap.auth.status === "logged-in") ||
        (settings.behavior.hideOnFullscreen && fullscreen));
    if (next === hidden) return;
    hidden = next;
    renderer.setHidden(next);
    void call("widget_set_hidden", { hidden: next });
  };

  core.on("playback", updateVisibility);
  core.on("auth", updateVisibility);

  await onEvent("settings://changed", (json) => {
    settings = parseSettings(json);
    applyCoreSettings(settings);
    renderer.setSettings(settings);
    renderer.setEditMode(!settings.window.locked);
    updateVisibility();
  });
  await onEvent("system://fullscreen", (fs) => {
    fullscreen = fs;
    updateVisibility();
  });

  // Broadcast state to the settings window preview.
  const broadcast = () => void emitEvent("core://snapshot", { ...core.getSnapshot(), wallClock: Date.now() });
  for (const ev of ["auth", "playback", "lyrics", "accent", "mood"] as const) core.on(ev, broadcast);
  setInterval(broadcast, 1000);

  // Right-click: Lock/Unlock position, Click-through, Settings. (While click-through the native
  // side catches the click instead, since the webview never sees it.)
  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    void call("widget_menu", {});
  });
  reportHitArea();

  core.start();
  updateVisibility();
}

void main();
