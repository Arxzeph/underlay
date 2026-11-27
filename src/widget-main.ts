import { createCore } from "./core";
import { createRenderer } from "./ui";
import { trackScreenSide } from "./ui/widget/placement";
import { loadSettings, parseSettings } from "./settings";
import { call, onEvent, emitEvent } from "./ipc";
import type { Settings } from "./types";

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

  core.start();
  updateVisibility();
}

void main();
