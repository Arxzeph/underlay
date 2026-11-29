import { call } from "../ipc";
import type { Lyrics } from "../types";
import type { TranslationItem } from "./translate";
import { isRecord } from "./util";

/** Not-found results are retried after this long. Positive results never expire. */
const NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000;

export interface LyricsCacheHit {
  lyrics: Lyrics | null;
}

function lyricsKey(trackId: string): string {
  return `lyrics-${trackId}`;
}

function translationKey(trackId: string, lang: string): string {
  return `tr-${trackId}-${lang.replace(/[^A-Za-z-]/g, "")}`;
}

function isLyricsLike(v: unknown): v is Lyrics {
  return isRecord(v) && Array.isArray(v.lines);
}

/** Cached lyrics for a track: a hit (possibly a fresh negative), or null on miss/expiry/error. */
export async function readLyricsCache(trackId: string, now: number = Date.now()): Promise<LyricsCacheHit | null> {
  try {
    const raw = await call("cache_read", { key: lyricsKey(trackId) });
    if (!raw) return null;
    const entry: unknown = JSON.parse(raw);
    // v2: v1 entries may hold censored LRCLIB uploads; refetch them once.
    if (!isRecord(entry) || entry.v !== 2) return null;
    const fetchedAt = entry.fetchedAt;
    if (typeof fetchedAt !== "number") return null;
    const lyrics = entry.lyrics;
    if (lyrics === null) return now - fetchedAt > NEGATIVE_TTL_MS ? null : { lyrics: null };
    return isLyricsLike(lyrics) ? { lyrics } : null;
  } catch {
    // Cache must never break playback.
    return null;
  }
}

/** Stores lyrics (or a negative result when null). Errors are swallowed. */
export async function writeLyricsCache(trackId: string, lyrics: Lyrics | null, now: number = Date.now()): Promise<void> {
  try {
    await call("cache_write", {
      key: lyricsKey(trackId),
      value: JSON.stringify({ v: 2, fetchedAt: now, lyrics }),
    });
  } catch {
    // Best effort.
  }
}

function sanitizeItem(v: unknown): TranslationItem | null {
  if (!isRecord(v)) return null;
  const out: TranslationItem = {};
  if (typeof v.t === "string") out.t = v.t;
  if (typeof v.r === "string") out.r = v.r;
  return out.t !== undefined || out.r !== undefined ? out : null;
}

/** Cached per-line translation items, only when the line count still matches. */
export async function readTranslationCache(
  trackId: string,
  lang: string,
  lineCount: number,
): Promise<Array<TranslationItem | null> | null> {
  try {
    const raw = await call("cache_read", { key: translationKey(trackId, lang) });
    if (!raw) return null;
    const entry: unknown = JSON.parse(raw);
    if (!isRecord(entry) || entry.v !== 1 || !Array.isArray(entry.items)) return null;
    const items = (entry.items as unknown[]).map(sanitizeItem);
    return items.length === lineCount ? items : null;
  } catch {
    return null;
  }
}

/** Stores per-line translation items. Errors are swallowed. */
export async function writeTranslationCache(
  trackId: string,
  lang: string,
  items: ReadonlyArray<TranslationItem | null>,
  now: number = Date.now(),
): Promise<void> {
  try {
    await call("cache_write", {
      key: translationKey(trackId, lang),
      value: JSON.stringify({ v: 1, fetchedAt: now, items }),
    });
  } catch {
    // Best effort.
  }
}
