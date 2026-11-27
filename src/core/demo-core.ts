import type { AuthState, ControlResult, CoreEvents, CoreSnapshot, Lyrics, LyricsCore, LyricLine, PlayerCommand, SyncFrame, Track } from "../types";
import { Emitter } from "./emitter";
import { buildLines, type LineEntry } from "./lrc-parser";
import { fillFrame } from "./sync";

const DEMO_DURATION_MS = 40000;

/** Original placeholder lines (not real lyrics). Gap lines have empty text. */
const DEMO_ENTRIES: LineEntry[] = [
  { startMs: 2000, text: "The kettle hums a little tune" },
  { startMs: 6000, text: "Light slides across the kitchen tiles" },
  { startMs: 10000, text: "We take our time, we have the day" },
  { startMs: 14000, text: "" },
  { startMs: 17000, text: "Paper boats on a river wide" },
  { startMs: 21000, text: "Drifting slow with nothing to hide" },
  {
    startMs: 25000,
    text: "こんにちは、また明日ね",
    translation: "Hello, see you tomorrow.",
    romanization: "Konnichiwa, mata ashita ne.",
  },
  { startMs: 29000, text: "Small lights gather on the glass" },
  { startMs: 33000, text: "" },
  { startMs: 35000, text: "Still here, still humming, then we fade" },
];

const DEMO_TRACK: Track = {
  id: "demo",
  title: "Demo track",
  artists: ["Underlay"],
  album: "Underlay Demo",
  durationMs: DEMO_DURATION_MS,
  albumArtUrl: null,
};

function mod(a: number, n: number): number {
  return ((a % n) + n) % n;
}

/**
 * Built-in looping sample song, always logged-in and playing. Used as the settings preview
 * fallback when nothing is playing. Needs no network.
 */
class DemoCoreImpl implements LyricsCore {
  private readonly emitter = new Emitter<CoreEvents>();
  private readonly baseLines: LyricLine[] = buildLines(DEMO_ENTRIES, DEMO_DURATION_MS);
  private readonly frame: SyncFrame = {
    positionMs: 0,
    activeIndex: -1,
    lineProgress: 0,
    trackProgress: 0,
    isPlaying: true,
  };
  private trOpts = { translation: true, romanization: true, targetLang: "en" };
  private lyrics: Lyrics = this.makeLyrics();
  private origin = 0;
  /** Position held while the preview's play/pause button has the demo paused, else null. */
  private pausedAt: number | null = null;
  private offset = 0;
  private hint = 0;
  private running = false;

  on<K extends keyof CoreEvents>(event: K, cb: (payload: CoreEvents[K]) => void): () => void {
    return this.emitter.on(event, cb);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.origin = performance.now();
    this.emitter.emit("auth", { status: "logged-in" });
    this.emitter.emit("track", DEMO_TRACK);
    this.emitter.emit("lyrics", { status: "ready", lyrics: this.lyrics });
    this.emitter.emit("playback", { track: DEMO_TRACK, isPlaying: true, progressMs: 0, sampledAt: this.origin });
  }

  stop(): void {
    this.running = false;
  }

  /** Offset-free position. */
  private basePos(now: number): number {
    return this.pausedAt ?? mod(now - this.origin, DEMO_DURATION_MS);
  }

  private positionAt(now: number): number {
    return mod(this.basePos(now) + this.offset, DEMO_DURATION_MS);
  }

  /** Play/pause and seek work locally so the preview's controls can be tried; next/previous restart. */
  async control(cmd: PlayerCommand): Promise<ControlResult> {
    const now = performance.now();
    if (cmd.kind === "toggle") {
      if (this.pausedAt === null) this.pausedAt = this.basePos(now);
      else {
        this.origin = now - this.pausedAt;
        this.pausedAt = null;
      }
    } else {
      const to = cmd.kind === "seek" ? mod(cmd.positionMs, DEMO_DURATION_MS) : 0;
      if (this.pausedAt === null) this.origin = now - to;
      else this.pausedAt = to;
      this.hint = 0;
    }
    this.emitter.emit("playback", this.getSnapshot().playback);
    return "ok";
  }

  getSnapshot(): CoreSnapshot {
    const now = performance.now();
    const auth: AuthState = { status: "logged-in" };
    return {
      auth,
      playback: { track: DEMO_TRACK, isPlaying: this.pausedAt === null, progressMs: this.basePos(now), sampledAt: now },
      lyrics: { status: "ready", lyrics: this.lyrics },
      accent: null,
      mood: "dreamy",
    };
  }

  /** Returns the shared frame object (valid until the next call). */
  getFrame(now: number = performance.now()): SyncFrame {
    this.hint = fillFrame(this.frame, this.positionAt(now), DEMO_DURATION_MS, this.pausedAt === null, this.lyrics, this.hint);
    return this.frame;
  }

  setOffset(ms: number): void {
    this.offset = Number.isFinite(ms) ? ms : 0;
  }

  setTranslation(opts: { translation: boolean; romanization: boolean; targetLang: string }): void {
    const changed = opts.translation !== this.trOpts.translation || opts.romanization !== this.trOpts.romanization;
    this.trOpts = { translation: opts.translation, romanization: opts.romanization, targetLang: opts.targetLang };
    if (!changed) return;
    this.lyrics = this.makeLyrics();
    this.emitter.emit("lyrics", { status: "ready", lyrics: this.lyrics });
  }

  /** No-op: the demo is always logged in. */
  async login(): Promise<void> {
    this.emitter.emit("auth", { status: "logged-in" });
  }

  /** No-op: the demo has no account. */
  async logout(): Promise<void> {
    // Intentionally empty.
  }

  private makeLyrics(): Lyrics {
    const lines = this.baseLines.map((l): LyricLine => {
      const out: LyricLine = { ...l };
      if (!this.trOpts.translation) delete out.translation;
      if (!this.trOpts.romanization) delete out.romanization;
      return out;
    });
    // "cache" marks a locally bundled source (no network lookup happened).
    return { trackId: DEMO_TRACK.id, synced: true, instrumental: false, lines, source: "cache" };
  }
}

/** Built-in sample song. Looping, synced, logged-in, playing. */
export function createDemoCore(): LyricsCore {
  return new DemoCoreImpl();
}
