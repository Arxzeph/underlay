import type { Lyrics, Mood, Track } from "../types";

/** Album art color statistics used as a mood signal. */
export interface ArtStats {
  /** Mean perceived lightness, 0..1. */
  luminance: number;
  /** Mean saturation, 0..1. */
  saturation: number;
  /** Warm vs cool balance, -1 (cool) .. 1 (warm). */
  warmth: number;
}

/** Computes color statistics for an album image. STUB: implemented by the font/mood agent. */
export async function analyzeArt(_url: string): Promise<ArtStats | null> {
  return null;
}

/** Infers the song's mood from lyrics + art. Pure. STUB: implemented by the font/mood agent. */
export function inferMood(_lyrics: Lyrics | null, _art: ArtStats | null, _track: Track | null): Mood {
  return "neutral";
}
