import { DEFAULT_SETTINGS, mergeDeep, toPreset } from "../../settings";
import type { PresetFile, Settings } from "../../types";

export interface BuiltInPreset {
  id: string;
  name: string;
  description: string;
  file: PresetFile;
}

/** Patches are deep-merged over DEFAULT_SETTINGS (window flags are never part of a preset). */
function build(id: string, name: string, description: string, patch: Record<string, unknown>): BuiltInPreset {
  const full = mergeDeep<Settings>(structuredClone(DEFAULT_SETTINGS), patch);
  return { id, name, description, file: toPreset(full, name) };
}

/** Three distinct built-in looks. */
export const BUILT_IN_PRESETS: BuiltInPreset[] = [
  build("quiet", "Quiet", "Small, left-aligned focus view with a thin progress line", {
    font: { weight: 400, sizePx: 26, letterSpacingEm: 0, lineHeight: 1.4 },
    colors: { active: "#ece9e1", inactive: "#9ea2aa", next: "#b9bdc5", inactiveOpacity: 0.3, glow: { enabled: false } },
    display: { mode: "focus", align: "left", inactiveScale: 0.8 },
    content: { trackLabel: true, progressBar: true, albumArt: false },
    animation: { transition: "slide", durationMs: 600, easing: "ease-out", inactiveBlurPx: 0.8 },
  }),
  build("stage", "Stage", "Large centered word-by-word lyrics tinted by the album", {
    font: { weight: 700, sizePx: 60, letterSpacingEm: -0.02, lineHeight: 1.12 },
    colors: {
      active: "#f4f1ea",
      inactive: "#ffffff",
      inactiveOpacity: 0.28,
      useAlbumAccent: true,
      glow: { enabled: true, radiusPx: 24, opacity: 0.45, useAccent: true },
    },
    display: { mode: "kinetic", align: "center", inactiveScale: 0.6 },
    content: { trackLabel: true, progressBar: false, albumArt: true },
    animation: { transition: "fade", durationMs: 360, easing: "ease-out" },
  }),
  build("ticker", "Ticker", "Compact single line with track label and progress", {
    font: { weight: 500, sizePx: 18, letterSpacingEm: 0, lineHeight: 1.3 },
    colors: { active: "#ecebe7", inactive: "#a3a5ab", inactiveOpacity: 0.5 },
    display: { mode: "single", align: "left" },
    content: { trackLabel: true, progressBar: true, albumArt: false },
    animation: { transition: "slide", durationMs: 260, easing: "spring" },
  }),
];
