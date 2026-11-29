import { fetch } from "@tauri-apps/plugin-http";
import type { Lyrics, Track } from "../types";
import { cleanTitle, normalize, primaryArtist } from "./clean-title";
import { parseLrc, plainToLines } from "./lrc-parser";
import { isRecord } from "./util";

const API = "https://lrclib.net/api";
const HEADERS = { "Lrclib-Client": "Underlay v0.1.0 (https://github.com/)" };
const NEAR_S = 3;
const FAR_S = 8;

interface LrcRecord {
  trackName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string;
  syncedLyrics: string;
}

function toRecord(v: unknown): LrcRecord | null {
  if (!isRecord(v)) return null;
  return {
    trackName: typeof v.trackName === "string" ? v.trackName : "",
    duration: typeof v.duration === "number" ? v.duration : 0,
    instrumental: v.instrumental === true,
    plainLyrics: typeof v.plainLyrics === "string" ? v.plainLyrics : "",
    syncedLyrics: typeof v.syncedLyrics === "string" ? v.syncedLyrics : "",
  };
}

function hasSynced(r: LrcRecord): boolean {
  return r.syncedLyrics.trim() !== "";
}

// Clean-edit marks some LRCLIB uploads use: "f-", "d-", "f**k", "n****", YouTube's "[ __ ]".
const CENSOR_MARK = /\b[a-z]{1,3}-(?=[\s,.!?)"]|$)|\b[a-z]+\*+[a-z]*|\[\s*_+\s*\]/gim;

/** Count of censor marks in a record's lyrics (stutters like "the-" count too, so only compare). */
export function censorScore(text: string): number {
  return text.match(CENSOR_MARK)?.length ?? 0;
}

function lyricText(r: LrcRecord): string {
  return hasSynced(r) ? r.syncedLyrics.replace(/\[\d+:\d+(?:[.:]\d+)?\]/g, "") : r.plainLyrics;
}

function recordCensor(r: LrcRecord): number {
  return censorScore(lyricText(r));
}

function hasAnyLyrics(r: LrcRecord): boolean {
  return r.instrumental || hasSynced(r) || r.plainLyrics.trim() !== "";
}

/** Returns parsed JSON, or undefined on 404. Throws on other HTTP or network failures. */
async function getJson(path: string, params: URLSearchParams): Promise<unknown> {
  const res = await fetch(`${API}${path}?${params.toString()}`, { headers: HEADERS });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`LRCLIB ${path} HTTP ${res.status}`);
  const body: unknown = await res.json();
  return body;
}

function toLyrics(track: Track, rec: LrcRecord, source: Lyrics["source"]): Lyrics | null {
  if (rec.instrumental) return { trackId: track.id, synced: false, instrumental: true, lines: [], source };
  if (hasSynced(rec)) {
    const lines = parseLrc(rec.syncedLyrics, track.durationMs);
    if (lines.some((l) => l.text !== "")) return { trackId: track.id, synced: true, instrumental: false, lines, source };
  }
  if (rec.plainLyrics.trim() !== "") {
    const lines = plainToLines(rec.plainLyrics, track.durationMs);
    if (lines.some((l) => l.text !== "")) return { trackId: track.id, synced: false, instrumental: false, lines, source };
  }
  return null;
}

/** Seconds difference to the target; unknown durations are excluded, unknown target is neutral. */
function durationDiff(r: LrcRecord, targetS: number): number {
  if (targetS <= 0) return 0;
  if (r.duration <= 0) return Number.POSITIVE_INFINITY;
  return Math.abs(r.duration - targetS);
}

/**
 * Best search hit: within 3 s of the target (synced preferred, then closest). If none, within 8 s
 * but only when the normalized title matches.
 */
function pickBest(records: readonly LrcRecord[], targetS: number, titleKey: string): LrcRecord | null {
  const candidates = records.filter(hasAnyLyrics);
  const rank = (a: LrcRecord, b: LrcRecord): number =>
    Number(hasSynced(b)) - Number(hasSynced(a)) ||
    recordCensor(a) - recordCensor(b) ||
    // Some clean edits drop the word outright; the full version is the longer text.
    lyricText(b).length - lyricText(a).length ||
    durationDiff(a, targetS) - durationDiff(b, targetS);

  const near = candidates.filter((r) => durationDiff(r, targetS) <= NEAR_S).sort(rank);
  if (near.length > 0) return near[0];

  const far = candidates
    .filter((r) => durationDiff(r, targetS) <= FAR_S && normalize(cleanTitle(r.trackName)) === titleKey)
    .sort(rank);
  return far.length > 0 ? far[0] : null;
}

function searchRecords(body: unknown): LrcRecord[] {
  if (!Array.isArray(body)) return [];
  const out: LrcRecord[] = [];
  for (const item of body as unknown[]) {
    const rec = toRecord(item);
    if (rec) out.push(rec);
  }
  return out;
}

/**
 * Resolves lyrics for a track via LRCLIB. Order: exact get, cleaned get, search by cleaned
 * title + artist, then free-text search. Returns null when nothing usable is found.
 * Throws on network or HTTP errors (caller handles retry).
 */
export async function findLyrics(track: Track): Promise<Lyrics | null> {
  const target = Math.round(track.durationMs / 1000);
  const artist = primaryArtist(track.artists);
  const cleaned = cleanTitle(track.title);
  const titleKey = normalize(cleaned);

  const getWith = async (title: string): Promise<LrcRecord | null> => {
    const params = new URLSearchParams([["track_name", title], ["artist_name", artist]]);
    if (track.album) params.set("album_name", track.album);
    if (target > 0) params.set("duration", String(target));
    return toRecord(await getJson("/get", params));
  };

  let exact: Lyrics | null = null;
  let exactRec: LrcRecord | null = null;
  for (const title of cleaned !== track.title ? [track.title, cleaned] : [track.title]) {
    exactRec = await getWith(title);
    exact = exactRec ? toLyrics(track, exactRec, "lrclib-get") : null;
    if (exact) break;
  }
  if (exact && exactRec && recordCensor(exactRec) === 0) return exact;

  const bySearch = searchRecords(
    await getJson("/search", new URLSearchParams([["track_name", cleaned], ["artist_name", artist]])),
  );
  if (exact && exactRec) {
    // The exact match is a clean edit: swap in another upload of the same song that has fewer marks.
    const raw = pickBest(bySearch.filter((r) => hasSynced(r) || !exact.synced), target, titleKey);
    const swap = raw && recordCensor(raw) < recordCensor(exactRec) ? toLyrics(track, raw, "lrclib-search") : null;
    return swap ?? exact;
  }
  const best = pickBest(bySearch, target, titleKey);
  if (best) {
    const lyrics = toLyrics(track, best, "lrclib-search");
    if (lyrics) return lyrics;
  }

  const byQuery = searchRecords(await getJson("/search", new URLSearchParams([["q", `${cleaned} ${artist}`.trim()]])));
  const bestQuery = pickBest(byQuery, target, titleKey);
  return bestQuery ? toLyrics(track, bestQuery, "lrclib-search") : null;
}
