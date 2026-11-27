import type { AuthState, ControlResult, CoreEvents, CoreSnapshot, LyricsCore, LyricsState, Mood, PlaybackState, PlayerCommand, SyncFrame } from "../types";
import { call, emitEvent, inTauri, onEvent } from "../ipc";
import { Emitter } from "./emitter";
import { fillFrame, positionAt, reconcilePlayback, type TimedPlayback } from "./sync";
import { errorMessage } from "./util";

/** The widget emits ~4 Hz; no snapshot for this long means the widget is gone. */
const STALE_AFTER_MS = 2000;
const STALE_CHECK_MS = 500;

const CLIENT_ID = import.meta.env.VITE_SPOTIFY_CLIENT_ID as string;

type SnapshotPayload = CoreSnapshot & { wallClock: number };

function plain(pb: TimedPlayback): PlaybackState {
  return { track: pb.track, isPlaying: pb.isPlaying, progressMs: pb.progressMs, sampledAt: pb.sampledAt };
}

/**
 * Settings-window preview. Mirrors the widget's core from `core://snapshot`.
 *
 * Clock handling: the widget's snapshot carries a progressMs already interpolated to the moment
 * the widget called getSnapshot() (offset-free), with a wallClock (Date.now()) taken at the same
 * moment. The mirror converts that instant to its own performance.now() clock:
 *   localSampledAt = performance.now() - (Date.now() - wallClock)
 * performance.now() origins differ between windows, so the widget's sampledAt is never used.
 * The mirror applies its own offset via setOffset, so offset previews update live.
 *
 * Translation is not mirrored locally: the widget applies settings to its own core and the
 * resulting lyrics (with translation lines) arrive in the snapshot.
 */
class MirrorCoreImpl implements LyricsCore {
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
  private lyricsJson = "";
  private accent: string | null = null;
  private mood: Mood = "neutral";
  private offset = 0;
  private hint = 0;
  private lastSeen = 0;
  private stale = true;
  private running = false;
  private session = 0;
  private unlisten: (() => void) | undefined;
  private staleTimer: ReturnType<typeof setInterval> | undefined;

  on<K extends keyof CoreEvents>(event: K, cb: (payload: CoreEvents[K]) => void): () => void {
    return this.emitter.on(event, cb);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const session = ++this.session;
    if (inTauri) {
      void onEvent("core://snapshot", (s) => {
        if (this.running) this.onSnapshot(s);
      }).then(
        (fn) => {
          if (this.running && session === this.session) this.unlisten = fn;
          else fn();
        },
        () => {
          // Event bridge unavailable outside Tauri.
        },
      );
    }
    this.staleTimer = setInterval(() => this.checkStale(), STALE_CHECK_MS);
  }

  stop(): void {
    this.running = false;
    this.session++;
    if (this.staleTimer !== undefined) clearInterval(this.staleTimer);
    this.staleTimer = undefined;
    this.unlisten?.();
    this.unlisten = undefined;
  }

  getSnapshot(): CoreSnapshot {
    const now = performance.now();
    return {
      auth: this.auth,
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

  setTranslation(_opts: { translation: boolean; romanization: boolean; targetLang: string }): void {
    // Intentionally a no-op: the widget's core applies translation and mirrors the result.
  }

  async login(): Promise<void> {
    this.setAuth({ status: "logging-in" });
    try {
      await call("spotify_login", { clientId: CLIENT_ID });
    } catch (err) {
      this.setAuth({ status: "error", error: errorMessage(err) });
    }
  }

  async logout(): Promise<void> {
    try {
      await call("spotify_logout", {});
    } catch (err) {
      this.setAuth({ status: "error", error: errorMessage(err) });
      return;
    }
    this.setAuth({ status: "logged-out" });
  }

  /** Forwarded to the widget, which runs it on the real core (and shows any failure there). */
  async control(cmd: PlayerCommand): Promise<ControlResult> {
    if (!inTauri) return "error";
    try {
      await emitEvent("player://command", cmd);
      return "ok";
    } catch {
      return "error";
    }
  }

  private onSnapshot(s: SnapshotPayload): void {
    const now = performance.now();
    this.lastSeen = now;
    this.stale = false;
    const localSampledAt = now - Math.max(0, Date.now() - s.wallClock);

    this.applyPlayback({
      track: s.playback.track,
      isPlaying: s.playback.isPlaying,
      progressMs: s.playback.progressMs,
      sampledAt: localSampledAt,
    });
    this.setAuthIfChanged(s.auth);
    this.setLyricsIfChanged(s.lyrics);
    if (s.accent !== this.accent) {
      this.accent = s.accent;
      this.emitter.emit("accent", s.accent);
    }
    const mood = s.mood ?? "neutral";
    if (mood !== this.mood) {
      this.mood = mood;
      this.emitter.emit("mood", mood);
    }
  }

  private applyPlayback(next: PlaybackState): void {
    const prevId = this.pb.track ? this.pb.track.id : null;
    const nextId = next.track ? next.track.id : null;
    if (prevId !== nextId) {
      this.pb = { ...next };
      this.hint = 0;
      this.emitter.emit("track", next.track);
    } else {
      this.pb = reconcilePlayback(this.pb, next);
    }
    this.emitter.emit("playback", plain(this.pb));
  }

  private setAuthIfChanged(a: AuthState): void {
    if (this.auth.status === a.status && this.auth.error === a.error) return;
    this.auth = a;
    this.emitter.emit("auth", a);
  }

  private setLyricsIfChanged(l: LyricsState): void {
    const json = JSON.stringify(l);
    if (json === this.lyricsJson) return;
    this.lyricsJson = json;
    this.lyrics = l;
    this.emitter.emit("lyrics", l);
  }

  /** Clears the displayed state when the widget stops sending snapshots. */
  private checkStale(): void {
    if (!this.running || this.stale || this.lastSeen === 0) return;
    if (performance.now() - this.lastSeen < STALE_AFTER_MS) return;
    this.stale = true;
    this.lyricsJson = "";
    const had = this.pb.track !== null;
    this.pb = { track: null, isPlaying: false, progressMs: 0, sampledAt: performance.now() };
    this.hint = 0;
    if (had) this.emitter.emit("track", null);
    this.emitter.emit("playback", plain(this.pb));
    this.lyrics = { status: "idle", lyrics: null };
    this.emitter.emit("lyrics", this.lyrics);
    if (this.accent !== null) {
      this.accent = null;
      this.emitter.emit("accent", null);
    }
    if (this.mood !== "neutral") {
      this.mood = "neutral";
      this.emitter.emit("mood", "neutral");
    }
  }

  private setAuth(a: AuthState): void {
    if (this.auth.status === a.status && this.auth.error === a.error) return;
    this.auth = a;
    this.emitter.emit("auth", a);
  }
}

/** Settings preview core that mirrors the widget over `core://snapshot`. */
export function createMirrorCore(): LyricsCore {
  return new MirrorCoreImpl();
}
