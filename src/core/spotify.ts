import { fetch } from "@tauri-apps/plugin-http";
import type { Track } from "../types";
import { call } from "../ipc";
import { errorMessage, isRecord } from "./util";

const NOW_PLAYING_URL = "https://api.spotify.com/v1/me/player/currently-playing?additional_types=track";
const DEFAULT_RETRY_MS = 5000;

export interface NowPlayingSample {
  /** Null when the playing item is not a track (episode, ad, unknown). */
  track: Track | null;
  isPlaying: boolean;
  /** Spotify progress_ms as received (RTT correction applied by the caller). */
  progressMs: number;
}

export type NowPlayingResult =
  /** sample null = nothing playing (204 or non-track item). */
  | { kind: "ok"; sample: NowPlayingSample | null }
  | { kind: "logged-out" }
  | { kind: "rate-limited"; retryAfterMs: number }
  | { kind: "error"; message: string };

/** Access token from Rust, or null when logged out. Rejects on IPC failure. */
export async function getAccessToken(clientId: string): Promise<string | null> {
  return call("spotify_token", { clientId });
}

function retryAfterMs(res: { headers: Headers }): number {
  const sec = Number(res.headers.get("Retry-After"));
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : DEFAULT_RETRY_MS;
}

function largestImageUrl(album: Record<string, unknown>): string | null {
  const images: unknown = album.images;
  if (!Array.isArray(images)) return null;
  let best: string | null = null;
  let bestWidth = -1;
  for (const img of images as unknown[]) {
    if (!isRecord(img) || typeof img.url !== "string") continue;
    const width = typeof img.width === "number" ? img.width : 0;
    if (width > bestWidth) {
      best = img.url;
      bestWidth = width;
    }
  }
  return best;
}

function mapTrack(item: Record<string, unknown>): Track | null {
  const name = typeof item.name === "string" ? item.name : "";
  if (name === "") return null;

  const artists: string[] = [];
  const rawArtists: unknown = item.artists;
  if (Array.isArray(rawArtists)) {
    for (const a of rawArtists as unknown[]) {
      if (isRecord(a) && typeof a.name === "string") artists.push(a.name);
    }
  }

  const album = isRecord(item.album) ? item.album : {};
  const albumName = typeof album.name === "string" ? album.name : "";
  // Local files have a null id; synthesize a stable-ish key so they still get lyrics lookups.
  const id = typeof item.id === "string" && item.id !== "" ? item.id : `local:${artists.join(",")}:${name}`;
  const track: Track = {
    id,
    title: name,
    artists,
    album: albumName,
    durationMs: typeof item.duration_ms === "number" ? item.duration_ms : 0,
    albumArtUrl: largestImageUrl(album),
  };
  const ext = item.external_ids;
  if (isRecord(ext) && typeof ext.isrc === "string") track.isrc = ext.isrc;
  return track;
}

/** Maps a currently-playing response body. Non-track items yield null. */
export function parseNowPlaying(body: unknown): NowPlayingSample | null {
  if (!isRecord(body) || body.currently_playing_type !== "track") return null;
  if (!isRecord(body.item)) return null;
  const track = mapTrack(body.item);
  if (!track) return null;
  return {
    track,
    isPlaying: body.is_playing === true,
    progressMs: typeof body.progress_ms === "number" ? body.progress_ms : 0,
  };
}

async function requestNowPlaying(token: string): Promise<Awaited<ReturnType<typeof fetch>>> {
  return fetch(NOW_PLAYING_URL, { headers: { Authorization: `Bearer ${token}` } });
}

/**
 * One currently-playing request. A 401 refetches the token once and retries; a second 401
 * means logged out. Never throws: failures are returned as results.
 */
export async function fetchNowPlaying(clientId: string): Promise<NowPlayingResult> {
  try {
    let token = await getAccessToken(clientId);
    if (!token) return { kind: "logged-out" };

    let res = await requestNowPlaying(token);
    if (res.status === 401) {
      token = await getAccessToken(clientId);
      if (!token) return { kind: "logged-out" };
      res = await requestNowPlaying(token);
      if (res.status === 401) return { kind: "logged-out" };
    }

    if (res.status === 204) return { kind: "ok", sample: null };
    if (res.status === 429) return { kind: "rate-limited", retryAfterMs: retryAfterMs(res) };
    if (!res.ok) return { kind: "error", message: `Spotify HTTP ${res.status}` };

    const text = await res.text();
    if (text === "") return { kind: "ok", sample: null };
    const body: unknown = JSON.parse(text);
    return { kind: "ok", sample: parseNowPlaying(body) };
  } catch (err) {
    return { kind: "error", message: errorMessage(err) };
  }
}
