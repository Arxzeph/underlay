import type { Align, Mood, PresetFile, ScreenSide, Settings } from "./types";
import { call } from "./ipc";

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  font: {
    family: "Segoe UI Variable Display",
    weight: 600,
    sizePx: 34,
    letterSpacingEm: -0.01,
    lineHeight: 1.25,
    italic: false,
    mood: {
      enabled: false,
      // Bundled families (src/ui/fonts/index.ts BUNDLED_FONTS), all with real italic faces; all but
      // IM Fell English also have real bold.
      fonts: {
        calm: "Cormorant Variable",
        melancholy: "Fraunces Variable",
        romantic: "Lobster Two",
        energetic: "Sansita",
        aggressive: "Exo 2 Variable",
        dreamy: "Josefin Sans Variable",
        freaky: "Bodoni Moda Variable",
        gothic: "Texturina Variable",
        haunted: "IM Fell English",
        heartbreak: "Grenze",
        triumphant: "Playfair Display Variable",
      },
    },
  },
  colors: {
    active: "#f4f1ea",
    inactive: "#c9cdd6",
    next: "#dfe2e8",
    inactiveOpacity: 0.42,
    opacity: 1,
    useAlbumAccent: false,
    shadow: { enabled: true, color: "#000000", blurPx: 14, offsetX: 0, offsetY: 2, opacity: 0.55 },
    glow: { enabled: false, color: "#ffffff", radiusPx: 18, opacity: 0.35, useAccent: true },
    outline: { enabled: false, color: "#000000", widthPx: 1 },
  },
  display: { mode: "focus", visibleLines: 5, align: "left", inactiveScale: 0.72, followScreenSide: true },
  content: {
    translation: false,
    romanization: false,
    translationLang: "en",
    trackLabel: true,
    progressBar: false,
    albumArt: false,
    controls: true,
  },
  animation: { enabled: true, transition: "slide", durationMs: 420, easing: "ease-out", inactiveBlurPx: 0.6 },
  behavior: { hideWhenIdle: true, hideOnFullscreen: true, offsetMs: 0, fallbackText: "" },
  window: { locked: true, clickThrough: true },
};

type Plain = Record<string, unknown>;
const isObj = (v: unknown): v is Plain => typeof v === "object" && v !== null && !Array.isArray(v);

/** Deep-merge `patch` onto `base`, keeping only keys known to `base` and values of the same primitive type. */
export function mergeDeep<T>(base: T, patch: unknown): T {
  if (!isObj(base) || !isObj(patch)) return base;
  const out: Plain = { ...base };
  for (const key of Object.keys(base)) {
    const b = (base as Plain)[key];
    const p = patch[key];
    if (p === undefined) continue;
    if (isObj(b)) out[key] = mergeDeep(b, p);
    else if (typeof p === typeof b) out[key] = p;
  }
  return out as T;
}

/** Mood fonts that shipped as earlier defaults; a mood still on one of them is upgraded to today's default. */
const OLD_MOOD_FONTS: Partial<Record<keyof Settings["font"]["mood"]["fonts"], string[]>> = {
  calm: ["Instrument Serif", "Italiana"],
  melancholy: ["Caveat Variable"],
  romantic: ["Playfair Display Variable", "Pinyon Script"],
  energetic: ["Space Grotesk Variable", "Bungee"],
  aggressive: ["Anton", "Pirata One"],
  dreamy: ["Syne Variable", "Poiret One"],
  freaky: ["Abril Fatface"],
  gothic: ["Cinzel Decorative"],
  heartbreak: ["Special Elite"],
  triumphant: ["Uncial Antiqua"],
};

export function parseSettings(json: string | null): Settings {
  if (!json) return structuredClone(DEFAULT_SETTINGS);
  try {
    const s = mergeDeep(structuredClone(DEFAULT_SETTINGS), JSON.parse(json));
    const fonts = s.font.mood.fonts;
    for (const m of Object.keys(OLD_MOOD_FONTS) as (keyof typeof fonts)[]) {
      if (OLD_MOOD_FONTS[m]?.includes(fonts[m])) fonts[m] = DEFAULT_SETTINGS.font.mood.fonts[m];
    }
    return s;
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export async function loadSettings(): Promise<Settings> {
  try {
    return parseSettings(await call("settings_load", {}));
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** Debounced persist + broadcast (Rust emits settings://changed). */
export function saveSettings(s: Settings, delayMs = 120): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void call("settings_save", { json: JSON.stringify(s) }), delayMs);
}

export function toPreset(s: Settings, name: string): PresetFile {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { window: _w, version: _v, ...rest } = s;
  return { kind: "underlay-preset", version: 1, name, settings: structuredClone(rest) };
}

/** Applies a preset onto current settings (keeps window flags). Throws on invalid file. */
export function applyPreset(current: Settings, json: string): Settings {
  const parsed: unknown = JSON.parse(json);
  if (!isObj(parsed) || (parsed.kind !== "underlay-preset" && parsed.kind !== "lyric-preset") || !isObj(parsed.settings)) {
    throw new Error("Not an Underlay preset file");
  }
  const merged = mergeDeep(structuredClone(current), parsed.settings);
  merged.window = { ...current.window };
  return merged;
}

/** Font family to render with: the mood font when mood fonts are on and the mood is known. */
export function effectiveFontFamily(s: Settings, mood: Mood): string {
  if (!s.font.mood.enabled || mood === "neutral") return s.font.family;
  return s.font.mood.fonts[mood] || s.font.family;
}

/** Alignment to render with: follows the screen side when that option is on. */
export function effectiveAlign(s: Settings, side: ScreenSide | null): Align {
  return s.display.followScreenSide && side ? side : s.display.align;
}
