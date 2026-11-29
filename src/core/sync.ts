import type { Lyrics, LyricLine, PlaybackState, SyncFrame } from "../types";
import { clamp01 } from "./util";

/** Drift at or above this (ms) is treated as a seek and snapped to immediately. */
export const SNAP_THRESHOLD_MS = 250;
/** Duration over which a small correction is blended in. */
export const SLEW_MS = 600;

/**
 * Decaying correction left over from a small poll drift. The residual is added on top of the
 * linear model and fades to zero linearly over SLEW_MS, so the displayed position never moves
 * backwards faster than real time (|residual| < SNAP_THRESHOLD_MS keeps velocity > 0.5x).
 */
export interface Residual {
  residualMs: number;
  startAt: number;
}

/** PlaybackState plus the internal smoothing residual. Structurally a PlaybackState. */
export interface TimedPlayback extends PlaybackState {
  residual?: Residual;
}

/** Residual contribution at time `now`. */
export function residualAt(pb: TimedPlayback, now: number): number {
  const r = pb.residual;
  if (!r) return 0;
  const t = (now - r.startAt) / SLEW_MS;
  if (t <= 0) return r.residualMs;
  if (t >= 1) return 0;
  return r.residualMs * (1 - t);
}

/**
 * Playback position at `now` with the user offset applied. Playing: progress + elapsed.
 * Paused: progress. Clamped to [0, durationMs] when the duration is known.
 */
export function positionAt(pb: TimedPlayback, now: number, offsetMs: number): number {
  const dur = pb.track ? pb.track.durationMs : 0;
  let pos = pb.progressMs + residualAt(pb, now);
  if (pb.isPlaying) pos += now - pb.sampledAt;
  pos += offsetMs;
  if (!Number.isFinite(pos)) return 0;
  if (pos < 0) return 0;
  if (dur > 0 && pos > dur) return dur;
  return pos;
}

/**
 * Merges a fresh poll into the current playback model. Track change, pause/resume and
 * drift >= SNAP_THRESHOLD_MS snap. Smaller drift while playing keeps the displayed position
 * continuous and blends the correction in over SLEW_MS.
 */
export function reconcilePlayback(prev: TimedPlayback, next: PlaybackState): TimedPlayback {
  const snap: TimedPlayback = {
    track: next.track,
    isPlaying: next.isPlaying,
    progressMs: next.progressMs,
    sampledAt: next.sampledAt,
  };
  if (!prev.isPlaying || !next.isPlaying) return snap;
  if ((prev.track?.id ?? null) !== (next.track?.id ?? null)) return snap;

  const current = positionAt(prev, next.sampledAt, 0);
  const drift = next.progressMs - current;
  if (Math.abs(drift) >= SNAP_THRESHOLD_MS) return snap;
  return { ...snap, residual: { residualMs: current - next.progressMs, startAt: next.sampledAt } };
}

/**
 * Index of the last line with startMs <= positionMs, or -1 before the first line.
 * Checks the hint and its successor first (O(1) while playing forward), then binary searches.
 */
export function findActiveIndex(lines: readonly LyricLine[], positionMs: number, hint: number): number {
  const n = lines.length;
  if (n === 0 || positionMs < lines[0].startMs) return -1;

  if (hint >= 0 && hint < n) {
    if (lines[hint].startMs <= positionMs && (hint + 1 >= n || lines[hint + 1].startMs > positionMs)) {
      return hint;
    }
    const h1 = hint + 1;
    if (h1 < n && lines[h1].startMs <= positionMs && (h1 + 1 >= n || lines[h1 + 1].startMs > positionMs)) {
      return h1;
    }
  }

  let lo = 0;
  let hi = n - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= positionMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Writes the per-frame values into `out` (reused object, no allocation). Only synced lyrics
 * produce an active line. Returns the new hint (active index, or 0 when none).
 */
export function fillFrame(
  out: SyncFrame,
  positionMs: number,
  durationMs: number,
  isPlaying: boolean,
  lyrics: Lyrics | null,
  hint: number,
): number {
  out.positionMs = positionMs;
  out.isPlaying = isPlaying;
  out.trackProgress = durationMs > 0 ? clamp01(positionMs / durationMs) : 0;
  out.activeIndex = -1;
  out.lineProgress = 0;
  // Unsynced lyrics carry estimated timings (plainToLines); they advance through the song too.
  if (!lyrics || lyrics.lines.length === 0) return 0;

  const idx = findActiveIndex(lyrics.lines, positionMs, hint);
  out.activeIndex = idx;
  if (idx < 0) return 0;
  const line = lyrics.lines[idx];
  const span = line.endMs - line.startMs;
  out.lineProgress = span > 0 ? clamp01((positionMs - line.startMs) / span) : 1;
  return idx;
}
