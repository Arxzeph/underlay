import { createCore } from "./core";
import { createRenderer } from "./ui";
import { controlFailureText } from "./ui/widget/renderer";
import { trackScreenSide } from "./ui/widget/placement";
import { loadSettings, parseSettings } from "./settings";
import { call, onEvent, emitEvent } from "./ipc";
import type { Settings } from "./types";

type Box = { l: number; t: number; r: number; b: number };

/** Padded window-relative rect (CSS px) of a box, or null when empty. */
function toRect(box: Box): { x: number; y: number; w: number; h: number } | null {
  if (!(box.r > box.l && box.b > box.t)) return null;
  const pad = 6;
  const x = Math.max(0, Math.floor(box.l - pad));
  const y = Math.max(0, Math.floor(box.t - pad));
  return {
    x,
    y,
    w: Math.ceil(Math.min(innerWidth, box.r + pad) - x),
    h: Math.ceil(Math.min(innerHeight, box.b + pad) - y),
  };
}

function rectKey(rect: { x: number; y: number; w: number; h: number } | null): string {
  return rect ? `${rect.x >> 2},${rect.y >> 2},${rect.w >> 2},${rect.h >> 2}` : "none";
}

/**
 * Reports (twice a second, only on change) the area covered by visible text and the area of the
 * playback controls + progress bar. While click-through, Rust uses the first to catch right-clicks
 * and detect hover, and lets the mouse reach the widget only inside the second.
 */
function reportHitAreas(): void {
  const range = document.createRange();
  let lastHit = "";
  let lastHot = "";
  const measure = () => {
    const hit: Box = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    const hot: Box = { ...hit };
    const grow = (box: Box, rect: DOMRect) => {
      if (rect.width < 1 || rect.height < 1) return;
      box.l = Math.min(box.l, rect.left);
      box.t = Math.min(box.t, rect.top);
      box.r = Math.max(box.r, rect.right);
      box.b = Math.max(box.b, rect.bottom);
    };
    const hidden = document.querySelector(".lw-root.lw-hidden") !== null;
    if (!hidden) {
      for (const el of document.querySelectorAll<HTMLElement>(".lw-text, .lw-sub, .lw-state, .lw-state-sub, .lw-meta")) {
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        range.selectNodeContents(el);
        grow(hit, el.classList.contains("lw-meta") ? el.getBoundingClientRect() : range.getBoundingClientRect());
      }
      // Controls count while transparent: they fade in once the pointer is over the widget.
      for (const el of document.querySelectorAll<HTMLElement>(".lw-ctl, .lw-bar")) {
        if (el.checkVisibility()) grow(hot, el.getBoundingClientRect());
      }
    }
    const hitRect = toRect(hit);
    const hotRect = toRect(hot);
    const hitKey = rectKey(hitRect);
    const hotKey = rectKey(hotRect);
    if (hitKey !== lastHit) {
      lastHit = hitKey;
      void call("widget_set_hit_rect", { rect: hitRect });
    }
    if (hotKey !== lastHot) {
      lastHot = hotKey;
      void call("widget_set_hot_rect", { rect: hotRect });
    }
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

  // Playback commands from the tray, the right-click menu and the settings preview.
  await onEvent("player://command", (cmd) => {
    void core.control(cmd).then((r) => {
      const text = controlFailureText(r);
      if (text) renderer.notify(text);
    });
  });
  // While click-through the webview gets no hover; Rust watches the pointer instead.
  await onEvent("widget://pointer", (over) => renderer.setPointerOver(over));
  // Play/Pause label in the tray and the right-click menu.
  let lastPlaying: boolean | null | undefined;
  core.on("playback", (pb) => {
    const playing = pb.track ? pb.isPlaying : null;
    if (playing === lastPlaying) return;
    lastPlaying = playing;
    void call("widget_set_playing", { playing });
  });

  // Right-click: Lock/Unlock position, Click-through, Settings. (While click-through the native
  // side catches the click instead, since the webview never sees it.)
  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    void call("widget_menu", {});
  });
  reportHitAreas();

  core.start();
  updateVisibility();
}

void main();
