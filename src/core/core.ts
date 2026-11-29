import type {
  AuthState,
  ControlResult,
  CoreEvents,
  CoreSnapshot,
  Lyrics,
  LyricsCore,
  LyricsState,
  Mood,
  PlaybackState,
  PlayerCommand,
  SyncFrame,
  Track,
} from "../types";
import { call, inTauri, onEvent } from "../ipc";
import { Emitter } from "./emitter";
import { extractAccent } from "./accent";
import { analyzeArt, inferMood, type ArtStats } from "./mood";
import { findLyrics } from "./lrclib";
import { plainToLines } from "./lrc-parser";
import { fetchNowPlaying, sendPlayerCommand, type NowPlayingResult } from "./spotify";
import {
  readLyricsCache,
  readTranslationCache,
  writeLyricsCache,
  writeTranslationCache,
} from "./cache";
import { applyTranslationItems, translateLines, type TranslationItem } from "./translate";
import { fillFrame, positionAt, reconcilePlayback, type TimedPlayback } from "./sync";
import { errorMessage } from "./util";

const POLL_PLAYING_MS = 3000;
const POLL_PAUSED_MS = 5000;
const POLL_IDLE_MS = 10000;
const POLL_LOGGED_OUT_MS = 15000;
/** Early poll lands this long after the expected track end. */
const EARLY_GRACE_MS = 400;
const EARLY_MIN_MS = 400;
const MAX_BACKOFF_MS = 30000;
const BACKOFF_BASE_MS = 2000;
const LYRIC_RETRY_BASE_MS = 5000;
const LYRIC_MAX_RETRIES = 3;
/** Spotify reflects a command after a moment: poll this often for a couple of rounds afterwards. */
const CONTROL_FOLLOW_UP_MS = 600;
const CONTROL_FOLLOW_UPS = 3;

/** Snapshot of playback as exposed to listeners (no internal residual). */
function plain(pb: TimedPlayback): PlaybackState {
  return { track: pb.track, isPlaying: pb.isPlaying, progressMs: pb.progressMs, sampledAt: pb.sampledAt };
}

class CoreImpl implements LyricsCore {
  private readonly clientId: string;
  private readonly emitter = new Emitter<CoreEvents>();
  private readonly frame: SyncFrame = {
    positionMs: 0,
    activeIndex: -1,
    lineProgress: 0,
    trackProgress: 0,
    isPlaying: false,
  };

  private auth: AuthState = { status: "unknown" };
  private pb: TimedPlayback = { track: null, isPlaying: false, progressMs: 0, sampledAt: 0 };
  private lyrics: LyricsState = { status: "idle", lyrics: null };
  /** Lyrics without any Google-sourced translation; the base for re-applying options. */
  private baseLyrics: Lyrics | null = null;
  private accent: string | null = null;
  private mood: Mood = "neutral";
  private artStats: ArtStats | null = null;
  private offset = 0;
  private trOpts = { translation: false, romanization: false, targetLang: "en" };
  private trItemsMemo: { key: string; items: Array<TranslationItem | null> } | null = null;
  private hint = 0;

  /** Bumped on every track change; async results from older generations are dropped. */
  private trackGen = 0;
  /** Bumped on every translation apply; same purpose for translation work. */
  private trGen = 0;
  private failures = 0;
  private lyricAttempts = 0;
  /** performance.now() when the last player command finished; polls started before it are stale. */
  private controlAt = 0;
  private followUps = 0;
  private controlChain: Promise<unknown> = Promise.resolve();

  private running = false;
  private session = 0;
  private polling = false;
  private pendingNow = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lyricTimer: ReturnType<typeof setTimeout> | undefined;
  private unlisten: (() => void) | undefined;

  constructor(clientId: string) {
    this.clientId = clientId;
  }

  on<K extends keyof CoreEvents>(event: K, cb: (payload: CoreEvents[K]) => void): () => void {
    return this.emitter.on(event, cb);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const session = ++this.session;
    if (inTauri) {
      // Any auth change re-polls: login/logout/refresh failure all flow through here.
      void onEvent("auth://changed", () => {
        if (this.running) this.refresh();
      }).then(
        (fn) => {
          if (this.running && session === this.session) this.unlisten = fn;
          else fn();
        },
        () => {
          // Event bridge unavailable (plain browser): polling still works.
        },
      );
    }
    this.refresh();
  }

  stop(): void {
    this.running = false;
    this.session++;
    this.clearTimer();
    this.clearLyricTimer();
    this.unlisten?.();
    this.unlisten = undefined;
  }

  getSnapshot(): CoreSnapshot {
    const now = performance.now();
    return {
      auth: this.auth,
      // Offset-free, interpolated position at `now`. The mirror core relies on this.
      playback: {
        track: this.pb.track,
        isPlaying: this.pb.isPlaying,
        progressMs: positionAt(this.pb, now, 0),
        sampledAt: now,
      },
      lyrics: this.lyrics,
      accent: this.accent,
      mood: this.mood,
    };
  }

  /** Returns the shared frame object (valid until the next call). */
  getFrame(now: number = performance.now()): SyncFrame {
    this.hint = fillFrame(
      this.frame,
      positionAt(this.pb, now, this.offset),
      this.pb.track ? this.pb.track.durationMs : 0,
      this.pb.isPlaying,
      this.lyrics.lyrics,
      this.hint,
    );
    return this.frame;
  }

  setOffset(ms: number): void {
    this.offset = Number.isFinite(ms) ? ms : 0;
  }

  setTranslation(opts: { translation: boolean; romanization: boolean; targetLang: string }): void {
    const prev = this.trOpts;
    const next = {
      translation: opts.translation,
      romanization: opts.romanization,
      targetLang: opts.targetLang || "en",
    };
    this.trOpts = next;
    if (
      prev.translation === next.translation &&
      prev.romanization === next.romanization &&
      prev.targetLang === next.targetLang
    ) {
      return;
    }
    if (this.baseLyrics) void this.refreshTranslation();
  }

  async login(): Promise<void> {
    this.setAuth({ status: "logging-in" });
    if (!inTauri) {
      this.setAuth({ status: "error", error: "Login requires the desktop app." });
      return;
    }
    try {
      await call("spotify_login", { clientId: this.clientId });
    } catch (err) {
      this.setAuth({ status: "error", error: errorMessage(err) });
      return;
    }
    this.failures = 0;
    this.refresh();
  }

  async logout(): Promise<void> {
    if (inTauri) {
      try {
        await call("spotify_logout", {});
      } catch (err) {
        this.setAuth({ status: "error", error: errorMessage(err) });
        return;
      }
    }
    this.setAuth({ status: "logged-out" });
    this.resetPlayback(performance.now());
    this.refresh();
  }

  control(cmd: PlayerCommand): Promise<ControlResult> {
    // Serialized, so a quick double-tap of play/pause reaches Spotify in order.
    const run = this.controlChain.then(() => this.runControl(cmd));
    this.controlChain = run;
    return run;
  }

  private async runControl(cmd: PlayerCommand): Promise<ControlResult> {
    if (!inTauri || this.auth.status !== "logged-in") return "reconnect";
    if (!this.pb.track && cmd.kind !== "toggle") return "no-device";
    const wasPlaying = this.pb.isPlaying;
    const now = performance.now();
    // Optimistic: the widget reacts at once instead of on the next poll.
    if (cmd.kind === "toggle" && this.pb.track) {
      this.pb = { track: this.pb.track, isPlaying: !wasPlaying, progressMs: positionAt(this.pb, now, 0), sampledAt: now };
      this.emitter.emit("playback", plain(this.pb));
    } else if (cmd.kind === "seek" && this.pb.track) {
      const max = this.pb.track.durationMs > 0 ? this.pb.track.durationMs : Infinity;
      this.pb = { track: this.pb.track, isPlaying: this.pb.isPlaying, progressMs: Math.min(max, Math.max(0, cmd.positionMs)), sampledAt: now };
      this.hint = 0;
      this.emitter.emit("playback", plain(this.pb));
    }
    const result = await sendPlayerCommand(this.clientId, cmd, wasPlaying);
    this.controlAt = performance.now();
    this.followUps = result === "ok" ? CONTROL_FOLLOW_UPS : 0;
    // Success: confirm soon. Failure: re-poll now, which undoes the optimistic change.
    if (this.running) {
      if (this.polling) this.pendingNow = true;
      else this.schedule(result === "ok" ? CONTROL_FOLLOW_UP_MS / 2 : 0);
    }
    return result;
  }

  /* ---------------------------------------------------------------- polling */

  private refresh(): void {
    if (!this.running) return;
    if (this.polling) {
      this.pendingNow = true;
      return;
    }
    this.schedule(0);
  }

  private schedule(delayMs: number): void {
    this.clearTimer();
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick();
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private clearLyricTimer(): void {
    if (this.lyricTimer !== undefined) clearTimeout(this.lyricTimer);
    this.lyricTimer = undefined;
  }

  /** One poll cycle. Never rejects. */
  private async tick(): Promise<void> {
    if (!this.running || this.polling) return;
    this.polling = true;
    let delay: number;
    try {
      delay = await this.pollOnce();
    } catch (err) {
      console.warn("[core] poll failed", errorMessage(err));
      delay = this.backoffMs();
    } finally {
      this.polling = false;
    }
    const immediate = this.pendingNow;
    this.pendingNow = false;
    if (this.followUps > 0) {
      this.followUps--;
      delay = Math.min(delay, CONTROL_FOLLOW_UP_MS);
    }
    if (this.running) this.schedule(immediate ? 0 : delay);
  }

  private async pollOnce(): Promise<number> {
    const t0 = performance.now();
    const result: NowPlayingResult = inTauri
      ? await fetchNowPlaying(this.clientId)
      : { kind: "logged-out" };
    const t1 = performance.now();
    // Started before a player command landed: it may describe the old state. Ask again.
    if (t0 < this.controlAt) return 0;
    // RTT midpoint: the response reflects the server state roughly halfway through the round trip.
    return this.apply(result, (t0 + t1) / 2);
  }

  private backoffMs(): number {
    this.failures++;
    return Math.min(MAX_BACKOFF_MS, BACKOFF_BASE_MS * 2 ** Math.min(this.failures - 1, 10));
  }

  /** Applies a poll result. Returns the delay until the next poll. */
  private apply(result: NowPlayingResult, sampledAt: number): number {
    switch (result.kind) {
      case "logged-out":
        this.failures = 0;
        this.setAuth({ status: "logged-out" });
        this.resetPlayback(sampledAt);
        return POLL_LOGGED_OUT_MS;

      case "rate-limited":
        return result.retryAfterMs;

      case "error":
        // Keep last known state; retry with backoff.
        console.warn("[core] spotify error", result.message);
        return this.backoffMs();

      case "ok": {
        this.failures = 0;
        if (this.auth.status !== "logged-in") this.setAuth({ status: "logged-in" });
        const sample = result.sample;
        const next: PlaybackState = {
          track: sample ? sample.track : null,
          isPlaying: sample ? sample.isPlaying : false,
          progressMs: sample ? sample.progressMs : 0,
          sampledAt,
        };
        const prevId = this.pb.track ? this.pb.track.id : null;
        const nextId = next.track ? next.track.id : null;
        if (prevId !== nextId) {
          this.pb = { ...next };
          this.hint = 0;
          this.onTrackChange(next.track);
        } else {
          this.pb = reconcilePlayback(this.pb, next);
        }
        this.emitter.emit("playback", plain(this.pb));
        return this.nextDelay(sampledAt);
      }
    }
  }

  private nextDelay(now: number): number {
    const track = this.pb.track;
    let base = POLL_IDLE_MS;
    if (track) base = this.pb.isPlaying ? POLL_PLAYING_MS : POLL_PAUSED_MS;
    if (track && this.pb.isPlaying && track.durationMs > 0) {
      const remaining = track.durationMs - positionAt(this.pb, now, 0);
      const early = Math.max(EARLY_MIN_MS, remaining + EARLY_GRACE_MS);
      if (early < base) return early;
    }
    return base;
  }

  private resetPlayback(now: number): void {
    const had = this.pb.track !== null;
    this.pb = { track: null, isPlaying: false, progressMs: 0, sampledAt: now };
    this.hint = 0;
    if (had) this.onTrackChange(null);
    this.emitter.emit("playback", plain(this.pb));
  }

  private setAuth(a: AuthState): void {
    if (this.auth.status === a.status && this.auth.error === a.error) return;
    this.auth = a;
    this.emitter.emit("auth", a);
  }

  /* ------------------------------------------------------------- track/lyrics */

  private setLyricsState(state: LyricsState): void {
    this.lyrics = state;
    this.emitter.emit("lyrics", state);
  }

  private onTrackChange(track: Track | null): void {
    const gen = ++this.trackGen;
    this.clearLyricTimer();
    this.lyricAttempts = 0;
    this.baseLyrics = null;
    this.hint = 0;
    this.emitter.emit("track", track);
    this.setLyricsState({ status: track ? "loading" : "idle", lyrics: null });
    if (this.accent !== null) {
      this.accent = null;
      this.emitter.emit("accent", null);
    }
    this.artStats = null;
    this.setMood("neutral");
    if (track) {
      void this.loadLyrics(track, gen);
      void this.loadAccent(track, gen);
      void this.loadArtStats(track, gen);
    }
  }

  private async loadLyrics(track: Track, gen: number): Promise<void> {
    try {
      const cached = await readLyricsCache(track.id);
      if (gen !== this.trackGen) return;

      let found: Lyrics | null;
      if (cached) {
        found = cached.lyrics ? { ...cached.lyrics, source: "cache" } : null;
        // Re-time cached plain lyrics with the current estimator (older entries were spread evenly).
        if (found && !found.synced && !found.instrumental) {
          const text = found.lines.map((l) => l.text).join("\n");
          found = { ...found, lines: plainToLines(text, track.durationMs) };
        }
      } else {
        found = await findLyrics(track);
        if (gen !== this.trackGen) return;
        await writeLyricsCache(track.id, found);
      }
      if (gen !== this.trackGen) return;

      if (!found) {
        this.baseLyrics = null;
        this.setLyricsState({ status: "not-found", lyrics: null });
        return;
      }
      this.baseLyrics = found;
      this.setLyricsState({ status: "ready", lyrics: found });
      this.recomputeMood();
      await this.refreshTranslation();
    } catch (err) {
      if (gen !== this.trackGen) return;
      this.baseLyrics = null;
      this.setLyricsState({ status: "error", lyrics: null, error: errorMessage(err) });
      this.scheduleLyricRetry(track, gen);
    }
  }

  private scheduleLyricRetry(track: Track, gen: number): void {
    if (this.lyricAttempts >= LYRIC_MAX_RETRIES || !this.running) return;
    const delay = Math.min(MAX_BACKOFF_MS, LYRIC_RETRY_BASE_MS * 2 ** this.lyricAttempts);
    this.lyricAttempts++;
    this.clearLyricTimer();
    this.lyricTimer = setTimeout(() => {
      this.lyricTimer = undefined;
      if (gen !== this.trackGen || !this.running) return;
      this.setLyricsState({ status: "loading", lyrics: null });
      void this.loadLyrics(track, gen);
    }, delay);
  }

  private async loadAccent(track: Track, gen: number): Promise<void> {
    if (!track.albumArtUrl) return;
    try {
      const color = await extractAccent(track.albumArtUrl);
      if (gen !== this.trackGen || color === this.accent) return;
      this.accent = color;
      this.emitter.emit("accent", color);
    } catch {
      // Accent is optional decoration.
    }
  }

  private async loadArtStats(track: Track, gen: number): Promise<void> {
    if (!track.albumArtUrl) return;
    try {
      const stats = await analyzeArt(track.albumArtUrl);
      if (gen !== this.trackGen) return;
      this.artStats = stats;
      this.recomputeMood();
    } catch {
      // Mood is optional decoration.
    }
  }

  /** Re-infers mood from whatever signals have arrived for the current track. */
  private recomputeMood(): void {
    let mood: Mood;
    try {
      mood = inferMood(this.baseLyrics, this.artStats, this.pb.track);
    } catch {
      mood = "neutral";
    }
    this.setMood(mood);
  }

  private setMood(mood: Mood): void {
    if (mood === this.mood) return;
    this.mood = mood;
    this.emitter.emit("mood", mood);
  }

  /** Items for the current base lyrics: memory, then cache, then network (cached only when complete). */
  private async translationItems(base: Lyrics, lang: string): Promise<Array<TranslationItem | null> | null> {
    const key = `${base.trackId}|${lang}`;
    if (this.trItemsMemo && this.trItemsMemo.key === key && this.trItemsMemo.items.length === base.lines.length) {
      return this.trItemsMemo.items;
    }
    const cached = await readTranslationCache(base.trackId, lang, base.lines.length);
    if (cached) {
      this.trItemsMemo = { key, items: cached };
      return cached;
    }
    const result = await translateLines(
      base.lines.map((l) => l.text),
      lang,
    );
    if (result.complete) {
      await writeTranslationCache(base.trackId, lang, result.items);
      this.trItemsMemo = { key, items: result.items };
    }
    return result.items;
  }

  /** Re-applies (or strips) translation/romanization on top of the base lyrics and re-emits. */
  private async refreshTranslation(): Promise<void> {
    const base = this.baseLyrics;
    if (!base) return;
    const opts = { ...this.trOpts };
    const trackGen = this.trackGen;
    const gen = ++this.trGen;
    const stale = (): boolean => gen !== this.trGen || trackGen !== this.trackGen || base !== this.baseLyrics;
    try {
      if (!opts.translation && !opts.romanization) {
        if (!stale() && this.lyrics.lyrics !== base) this.setLyricsState({ status: "ready", lyrics: base });
        return;
      }
      const items = await this.translationItems(base, opts.targetLang);
      if (stale() || !items) return;
      this.setLyricsState({ status: "ready", lyrics: applyTranslationItems(base, items, opts) });
    } catch {
      // Translation is optional; the untranslated lyrics stay on screen.
    }
  }
}

/** Real core: Spotify polling, LRCLIB lookup, sync engine. Runs in the widget window. */
export function createCore(opts: { clientId: string }): LyricsCore {
  return new CoreImpl(opts.clientId);
}
