/**
 * Shared contract between src/core (data), src/ui (rendering) and src-tauri (native).
 * Change it deliberately: every layer depends on these shapes.
 */

/* ------------------------------------------------------------------ */
/* Domain                                                              */
/* ------------------------------------------------------------------ */

export interface Track {
  /** Spotify track id. */
  id: string;
  title: string;
  artists: string[];
  album: string;
  durationMs: number;
  /** Largest album image URL, or null. */
  albumArtUrl: string | null;
  isrc?: string;
}

export interface PlaybackState {
  track: Track | null;
  isPlaying: boolean;
  /** Spotify progress_ms, latency-corrected, valid at `sampledAt`. Offset NOT applied. */
  progressMs: number;
  /** performance.now() timestamp at which progressMs was true. */
  sampledAt: number;
}

export interface LyricWord {
  text: string;
  startMs: number;
  endMs: number;
}

export interface LyricLine {
  index: number;
  startMs: number;
  /** Start of the next line, or track end / startMs + 5000 for the last line. */
  endMs: number;
  /** Empty string = instrumental gap / spacer line. */
  text: string;
  translation?: string;
  romanization?: string;
  /** Always populated for non-empty text. Real timings from enhanced LRC, else estimated. */
  words: LyricWord[];
  wordsEstimated: boolean;
}

export type LyricsSource = "lrclib-get" | "lrclib-search" | "cache";

export interface Lyrics {
  trackId: string;
  /** false = plainLyrics only; startMs/endMs are then evenly spread estimates and UI should not karaoke-highlight. */
  synced: boolean;
  instrumental: boolean;
  lines: LyricLine[];
  source: LyricsSource;
}

export type LyricsStatus = "idle" | "loading" | "ready" | "not-found" | "error";

export interface LyricsState {
  status: LyricsStatus;
  lyrics: Lyrics | null;
  error?: string;
}

export type AuthStatus = "unknown" | "logged-out" | "logging-in" | "logged-in" | "error";

export interface AuthState {
  status: AuthStatus;
  error?: string;
}

/** A playback command for Spotify (needs Premium and the user-modify-playback-state scope). */
export type PlayerCommand =
  | { kind: "toggle" }
  | { kind: "next" }
  | { kind: "previous" }
  /** Absolute track position, offset-free. */
  | { kind: "seek"; positionMs: number };

/** Outcome of a PlayerCommand. "reconnect" = the login predates playback control (missing scope). */
export type ControlResult = "ok" | "reconnect" | "premium" | "no-device" | "error";

/** What the renderer reads every animation frame. */
export interface SyncFrame {
  /** Interpolated playback position with user offset applied (ms). */
  positionMs: number;
  /** Index into lyrics.lines of the current line; -1 before the first line or when no synced lyrics. */
  activeIndex: number;
  /** 0..1 progress through the active line. */
  lineProgress: number;
  /** 0..1 progress through the track. */
  trackProgress: number;
  isPlaying: boolean;
}

export interface CoreSnapshot {
  auth: AuthState;
  playback: PlaybackState;
  lyrics: LyricsState;
  /** Accent color "#rrggbb" extracted from album art, or null. */
  accent: string | null;
  /** Inferred mood of the current track ("neutral" when unknown / nothing playing). */
  mood: Mood;
}

export interface CoreEvents {
  auth: AuthState;
  /** Emitted on every poll result (not every frame). */
  playback: PlaybackState;
  /** Emitted when the track id changes (including to null). */
  track: Track | null;
  lyrics: LyricsState;
  accent: string | null;
  mood: Mood;
}

/**
 * The data layer as seen by the UI. Three implementations live in src/core:
 *  - createCore()        real Spotify + LRCLIB, runs in the widget window
 *  - createMirrorCore()  settings-window preview; mirrors the widget's core via the `core://snapshot` event
 *  - createDemoCore()    built-in sample song looping, used when nothing is playing (preview fallback)
 */
export interface LyricsCore {
  start(): void;
  stop(): void;
  on<K extends keyof CoreEvents>(event: K, cb: (payload: CoreEvents[K]) => void): () => void;
  getSnapshot(): CoreSnapshot;
  /** Cheap, pure; call from requestAnimationFrame. `now` defaults to performance.now(). */
  getFrame(now?: number): SyncFrame;
  setOffset(ms: number): void;
  /** Enables/disables fetching translation + romanization lines. */
  setTranslation(opts: { translation: boolean; romanization: boolean; targetLang: string }): void;
  login(): Promise<void>;
  logout(): Promise<void>;
  /** Sends a playback command; the core updates its state optimistically and re-polls. Never rejects. */
  control(cmd: PlayerCommand): Promise<ControlResult>;
}

/* ------------------------------------------------------------------ */
/* Settings (persisted as JSON by src-tauri)                            */
/* ------------------------------------------------------------------ */

export type DisplayMode = "single" | "focus" | "scroll" | "kinetic";
export type Align = "left" | "center" | "right";
/** Which part of its monitor the widget sits on. */
export type ScreenSide = "left" | "center" | "right";

/**
 * Song mood, inferred locally from lyric sentiment + album art colors (Spotify's audio-features
 * API is closed to new apps). "neutral" means no confident signal.
 */
export type Mood = "neutral" | "calm" | "melancholy" | "romantic" | "freaky" | "energetic" | "aggressive" | "dreamy";
export const MOODS: readonly Mood[] = ["neutral", "calm", "melancholy", "romantic", "freaky", "energetic", "aggressive", "dreamy"];
export type TransitionType = "none" | "fade" | "slide" | "scale" | "blur";
export type Easing = "linear" | "ease" | "ease-out" | "ease-in-out" | "spring";

export interface Settings {
  version: 1;
  font: {
    /** CSS font-family name of an installed font. */
    family: string;
    weight: number; // 100..900
    sizePx: number; // active line size; inactive lines scale from this
    letterSpacingEm: number; // -0.1..0.3
    lineHeight: number; // unitless, 0.9..2.4
    italic: boolean;
    /** Swap the font family per song mood. `neutral` falls back to `family`. */
    mood: {
      enabled: boolean;
      fonts: Record<Exclude<Mood, "neutral">, string>;
    };
  };
  colors: {
    active: string; // "#rrggbb"
    inactive: string;
    next: string;
    /** Opacity of inactive / next lines, 0..1. */
    inactiveOpacity: number;
    /** Overall widget opacity, 0..1. */
    opacity: number;
    /** When true and an accent is available, it replaces `active`. */
    useAlbumAccent: boolean;
    shadow: { enabled: boolean; color: string; blurPx: number; offsetX: number; offsetY: number; opacity: number };
    glow: { enabled: boolean; color: string; radiusPx: number; opacity: number; useAccent: boolean };
    outline: { enabled: boolean; color: string; widthPx: number };
  };
  display: {
    mode: DisplayMode;
    /** Used by "scroll" (odd numbers 3..15) — "single"=1, "focus"=3, "kinetic"=1 (+ optional next line). */
    visibleLines: number;
    align: Align;
    /** Scale of non-active lines relative to font.sizePx, 0.5..1. */
    inactiveScale: number;
    /**
     * Align to the screen edge the widget is nearest: left half -> left, right half -> right,
     * a narrow middle band -> center. Overrides `align` while on.
     */
    followScreenSide: boolean;
  };
  content: {
    translation: boolean;
    romanization: boolean;
    /** BCP-47 target language for translation, e.g. "en". */
    translationLang: string;
    trackLabel: boolean;
    progressBar: boolean;
    albumArt: boolean;
    /** Previous / play-pause / next buttons, shown while the pointer is over the widget. */
    controls: boolean;
  };
  animation: {
    enabled: boolean;
    transition: TransitionType;
    durationMs: number; // 0..1500
    easing: Easing;
    /** Blur applied to inactive lines, px 0..8. */
    inactiveBlurPx: number;
  };
  behavior: {
    hideWhenIdle: boolean;
    hideOnFullscreen: boolean;
    /** Added to playback position. Positive = lyrics appear earlier. */
    offsetMs: number;
    /** Shown when lyrics are not found. Empty string = show nothing. */
    fallbackText: string;
  };
  window: {
    /** Locked = cannot be dragged/resized. Toggled from tray too. */
    locked: boolean;
    /** Mouse events pass through to the desktop. Toggled from tray too. */
    clickThrough: boolean;
  };
}

/** Exported/imported preset file shape. `window` is never part of a preset. */
export interface PresetFile {
  /** "lyric-preset" files from before the rename are still accepted on import. */
  kind: "underlay-preset";
  version: 1;
  name: string;
  settings: Omit<Settings, "window" | "version">;
}

/* ------------------------------------------------------------------ */
/* IPC contract with src-tauri (commands + events)                      */
/* ------------------------------------------------------------------ */

/** Tauri command name -> [args, return]. Wrapped by src/ipc.ts. JS args are camelCase; Tauri maps them to snake_case Rust params. */
export interface Commands {
  /** Returns the raw settings JSON string, or null if no file exists yet. */
  settings_load: [Record<string, never>, string | null];
  /** Persists atomically, applies window flags (clickThrough), updates tray checks, emits `settings://changed` to all windows. */
  settings_save: [{ json: string }, void];

  /** Real OS state of launch at login (HKCU Run entry). */
  autostart_get: [Record<string, never>, boolean];
  /** Enables/disables launch at login (quiet start); returns the resulting real state. Rejects with an error string. */
  autostart_set: [{ enabled: boolean }, boolean];

  /** Full PKCE flow: opens browser, listens on 127.0.0.1:3000/callback, exchanges code, persists tokens. Rejects on error / 5 min timeout. */
  spotify_login: [{ clientId: string }, void];
  /** Valid access token (refreshing if <60s left), or null if not logged in / refresh failed. */
  spotify_token: [{ clientId: string }, string | null];
  spotify_logout: [Record<string, never>, void];
  /** Whether the stored login was granted playback control (logins from before it was added were not). */
  spotify_can_control: [Record<string, never>, boolean];

  /** Lyrics cache in app cache dir. Key is sanitized by Rust. */
  cache_read: [{ key: string }, string | null];
  cache_write: [{ key: string; value: string }, void];

  /** Installed font family names, sorted, de-duplicated. */
  list_fonts: [Record<string, never>, string[]];

  /** Shows + focuses the settings window (creates it if needed). */
  open_settings: [Record<string, never>, void];
  /** Widget content hidden (idle/fullscreen): Rust makes the window ignore cursor events while hidden. */
  widget_set_hidden: [{ hidden: boolean }, void];

  /** Opens a native save dialog and writes `json`. Returns path or null if cancelled. */
  preset_export: [{ json: string; suggestedName: string }, string | null];
  /** Opens a native open dialog, returns file contents or null if cancelled. */
  preset_import: [Record<string, never>, string | null];

  /**
   * Snapshot of the desktop layer (wallpaper + icons, no app windows) as a JPEG data URL, with the
   * widget's rect on it. Works for live wallpaper engines too. Null when capture is unavailable.
   */
  desktop_backdrop: [Record<string, never>, DesktopBackdrop | null];

  /** Opens the widget's right-click menu (Lock/Unlock position, Click-through, Settings) at the cursor. */
  widget_menu: [Record<string, never>, void];
  /**
   * Where the widget's visible text is (CSS px, relative to the widget window), or null when it
   * shows nothing. While click-through, right-clicks inside this rect open the widget menu.
   */
  widget_set_hit_rect: [{ rect: { x: number; y: number; w: number; h: number } | null }, void];
  /**
   * Where the widget's interactive controls (buttons, progress bar) are, same units as the hit rect.
   * While click-through, the widget takes the mouse only while the pointer is inside this rect.
   */
  widget_set_hot_rect: [{ rect: { x: number; y: number; w: number; h: number } | null }, void];
  /** Playback state for the tray / right-click menu labels. null = nothing playing. */
  widget_set_playing: [{ playing: boolean | null }, void];
}

export interface LogicalRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DesktopBackdrop {
  dataUrl: string;
  /** Captured desktop rect, logical px. */
  desktop: LogicalRect;
  /** Widget rect relative to the captured desktop's top-left, logical px. */
  widget: LogicalRect;
}

export interface AppEvents {
  /** Rust -> all windows, payload = settings JSON string. */
  "settings://changed": string;
  /** Rust -> all windows. true while a fullscreen app/game is in the foreground. */
  "system://fullscreen": boolean;
  /** Rust -> all windows after login/logout/refresh failure. */
  "auth://changed": { loggedIn: boolean };
  /** Widget window -> all windows, 1 Hz plus on every change. Used by createMirrorCore(). */
  /** Tray, widget menu or settings preview -> widget window, which runs it on the real core. */
  "player://command": PlayerCommand;
  /** Rust -> widget while click-through: whether the pointer is over the widget's content. */
  "widget://pointer": boolean;
  "core://snapshot": CoreSnapshot & { /** Date.now() when emitted, for cross-window interpolation. */ wallClock: number };
}

/* ------------------------------------------------------------------ */
/* Module entry points (implemented by agents)                          */
/* ------------------------------------------------------------------ */

/** src/core/index.ts must export these. */
export interface CoreModule {
  createCore(opts: { clientId: string }): LyricsCore;
  createMirrorCore(): LyricsCore;
  createDemoCore(): LyricsCore;
}

export interface WidgetRenderer {
  /** Apply settings; must be cheap enough to call on every slider tick. */
  setSettings(settings: Settings): void;
  /** Swap the data source (preview switches mirror <-> demo). */
  setCore(core: LyricsCore): void;
  /** Hidden by behavior rules (idle / fullscreen). Renderer fades out/in. */
  setHidden(hidden: boolean): void;
  /** Edit mode when the window is unlocked: shows bounds + drag affordance. */
  setEditMode(on: boolean): void;
  /** Screen side the widget sits on (used when display.followScreenSide is on). */
  setScreenSide(side: ScreenSide): void;
  /** Pointer over the content while click-through (reported natively; the webview sees no mouse). */
  setPointerOver(over: boolean): void;
  /** Shows a short transient message under the lyrics. */
  notify(text: string): void;
  destroy(): void;
}

/** src/ui/index.ts must export these. */
export interface UiModule {
  createRenderer(root: HTMLElement, core: LyricsCore, settings: Settings, opts: { preview: boolean }): WidgetRenderer;
  /** Mounts the whole settings window UI (includes its own preview renderer). */
  mountSettings(root: HTMLElement): Promise<void>;
}
