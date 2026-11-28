import { fetch } from "@tauri-apps/plugin-http";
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

type Scored = Exclude<Mood, "neutral">;

/** Art is sampled at this size; 32 px is plenty for mean color statistics. */
const STAT_PX = 32;

/* ------------------------------------------------------------------ */
/* Image loading (shared with accent.ts)                               */
/* ------------------------------------------------------------------ */

/** Standard HSL conversion; components in 0..1, hue in degrees 0..360. */
export function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s, l };
}

/**
 * Downscaled RGBA pixels of an album image (size x size). Fetched through the Tauri HTTP plugin.
 * Null when no 2d context exists.
 */
export async function loadArtPixels(url: string, size: number): Promise<Uint8ClampedArray | null> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`album art HTTP ${res.status}`);
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, size, size);
    return ctx.getImageData(0, 0, size, size).data;
  } finally {
    bitmap.close();
  }
}

/** Mean lightness, saturation and warmth of opaque pixels. Null when there are none. */
function computeStats(data: Uint8ClampedArray): ArtStats | null {
  let n = 0;
  let lSum = 0;
  let sSum = 0;
  let warmNum = 0;
  let warmDen = 0;
  for (let i = 0; i < data.length; i += 4) {
    if ((data[i + 3] ?? 0) < 128) continue;
    const { h, s, l } = rgbToHsl((data[i] ?? 0) / 255, (data[i + 1] ?? 0) / 255, (data[i + 2] ?? 0) / 255);
    n++;
    lSum += l;
    sSum += s;
    // Hue weight: +1 at orange (30 deg), -1 at cyan-blue (210 deg). Greys (low saturation) do not vote.
    if (s > 0.08) {
      const hueWeight = Math.cos(((h - 30) * Math.PI) / 180);
      warmNum += s * hueWeight;
      warmDen += s;
    }
  }
  if (n === 0) return null;
  return {
    luminance: lSum / n,
    saturation: sSum / n,
    warmth: warmDen > 0 ? clamp(warmNum / warmDen, -1, 1) : 0,
  };
}

/** Computes color statistics for an album image. Resolves null on any failure. */
export async function analyzeArt(url: string): Promise<ArtStats | null> {
  try {
    const pixels = await loadArtPixels(url, STAT_PX);
    return pixels ? computeStats(pixels) : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Lyric lexicon                                                       */
/* ------------------------------------------------------------------ */

/**
 * Hand-built sentiment lexicon: English stems (plus common romanized Hindi/Urdu words). A word belongs to
 * one mood; the first list that claims it wins. Matching is on lowercase ASCII tokens.
 */
const LEXICON: Record<Scored, string[]> = {
  // Bedroom songs (The Weeknd, PARTYNEXTDOOR, Tory Lanez...). Listed first so these words are not
  // claimed by romantic or energetic.
  freaky: [
    "freak", "freaky", "freaks", "bed", "bedroom", "sheets", "naked", "skin", "sex", "sexy", "ride",
    "riding", "grind", "grinding", "wet", "moan", "moaning", "tongue", "waist", "hips", "thighs", "lick",
    "taste", "mouth", "undress", "lingerie", "lips", "touch", "touching", "desire", "body", "bodies", "position",
    "positions", "pussy", "deeper", "throat", "nasty", "dirty", "lust", "seduce", "tease",
    "arch", "spread", "flesh", "panties", "strip", "stripper", "lap", "neck", "bite",
    "scratch", "sweat", "sweating", "wetter", "pillow", "pillows", "hotel",
  ],
  romantic: [
    "love", "lover", "lovers", "loving", "heart", "hearts", "kiss", "kisses", "baby", "darling", "honey",
    "sweetheart", "romance", "forever", "together", "embrace", "adore", "beloved", "crush", "hug", "hold",
    "beautiful", "sweet", "dear", "valentine", "cuddle", "gorgeous", "sweetest", "tender", "yours", "mine",
    "babe", "kissing", "babygirl",
    "dil", "pyaar", "ishq", "mohabbat", "sanam", "jaan", "mehboob", "janam",
  ],
  melancholy: [
    "sad", "sadness", "cry", "crying", "tears", "tear", "lonely", "loneliness", "alone", "pain", "hurt",
    "hurting", "miss", "goodbye", "gone", "broken", "empty", "grief", "sorrow", "regret", "weep", "weeping",
    "blue", "lost", "ache", "aching", "scar", "scars", "wound", "wounds", "mourn", "funeral", "forgotten",
    "dard", "yaad", "judaai", "tanha", "aansu", "rona", "gham", "bekhayal",
  ],
  calm: [
    "calm", "peace", "peaceful", "quiet", "gentle", "slow", "slowly", "breathe", "rest", "sleep", "soft",
    "softly", "easy", "still", "serene", "lullaby", "morning", "sunrise", "breeze", "hush", "relax",
    "home", "stillness", "simple", "patient", "stay", "warm", "shelter", "harbor", "sunday", "lazy",
    "khamoshi", "sukoon", "aaram",
  ],
  energetic: [
    "dance", "dancing", "party", "jump", "jumping", "shake", "shaking", "wild", "hype", "loud", "jam",
    "groove", "bounce", "bouncing", "celebrate", "celebration", "fun", "rock", "rocking", "tonight",
    "electric", "bang", "lit", "rush", "sweat", "boogie", "turn", "beat", "bass", "club", "dancefloor",
    "move", "moving", "faster", "go", "drop", "bounce", "pop", "vibe", "turnt", "crazy",
    "money", "diamonds", "carats", "ice", "drip", "flex", "racks", "bands", "stunt", "ballin",
    "naach", "nachna", "masti", "dhoom", "jhoom",
  ],
  aggressive: [
    "kill", "killing", "fight", "fighting", "blood", "hate", "hated", "rage", "angry", "anger", "punch",
    "war", "scream", "screaming", "shoot", "gun", "guns", "bullet", "bullets", "enemy", "enemies", "break",
    "destroy", "violence", "murder", "die", "burn", "burning", "hell", "devil", "knife", "bomb", "attack",
    "revenge", "chains", "bleed", "smash", "slaughter", "fists", "fury", "wrath", "hunt", "predator",
    "threat", "terror", "weapon", "brutal", "savage", "ruin",
  ],
  dreamy: [
    "dream", "dreams", "dreaming", "dreamer", "sky", "stars", "star", "clouds", "cloud", "float", "floating",
    "drift", "drifting", "fly", "flying", "wings", "haze", "fog", "mist", "cosmic", "galaxy", "moon",
    "moonlight", "ocean", "sea", "waves", "space", "infinite", "endless", "glow", "glowing", "shimmer",
    "sparkle", "twilight", "aurora", "ethereal", "heaven", "angel", "celestial", "velvet", "fade", "echo",
    "reverie", "mirage", "khwab", "chaand", "taare", "aasman", "sitare",
  ],
};

const WORD_MOOD = new Map<string, Scored>();
for (const mood of Object.keys(LEXICON) as Scored[]) {
  for (const word of LEXICON[mood]) if (!WORD_MOOD.has(word)) WORD_MOOD.set(word, mood);
}

/** Title keywords add a small fixed weight to their mood. */
const TITLE_HINTS: Record<string, Scored> = {
  sex: "freaky", sexy: "freaky", bed: "freaky", body: "freaky", freak: "freaky", girls: "freaky", take: "freaky",
  love: "romantic", heart: "romantic", kiss: "romantic", darling: "romantic", pyaar: "romantic", ishq: "romantic",
  rain: "melancholy", tears: "melancholy", goodbye: "melancholy", lonely: "melancholy", sad: "melancholy",
  night: "dreamy", dream: "dreamy", dreams: "dreamy", stars: "dreamy", moon: "dreamy", sky: "dreamy",
  peace: "calm", calm: "calm", sleep: "calm", morning: "calm", lullaby: "calm",
  dance: "energetic", party: "energetic", tonight: "energetic", fire: "energetic", run: "energetic",
  fight: "aggressive", war: "aggressive", blood: "aggressive", kill: "aggressive", rage: "aggressive",
};

const TITLE_WEIGHT = 0.2;
const TITLE_CAP = 0.4;

/* ------------------------------------------------------------------ */
/* Scoring                                                             */
/* ------------------------------------------------------------------ */

/** Lyrics need at least this many unique words to count as a text signal. */
const MIN_LYRIC_WORDS = 8;
/** A mood needs at least this many lexicon hits before the lyric density counts. */
const MIN_HITS = 2;
/** Lexicon hits / words that score 1 (real lyrics run 1-5 %). */
const DENSITY_FULL = 0.04;
/** Upper bound of the lyric component. */
const LYRIC_CAP = 3;
/** Weight of the album art component next to the lyric component. */
const ART_WEIGHT = 0.5;

/** With lyrics: best score must reach this, and lead the runner-up by MARGIN. */
const LYRIC_MIN = 0.25;
const LYRIC_MARGIN = 0.05;
/** Art only (no, instrumental or inconclusive lyrics): art alone is a weaker signal. */
const ART_MIN = 0.35;
const ART_MARGIN = 0.08;

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));
const unit = (v: number): number => clamp(v, 0, 1);

function zeroScores(): Record<Scored, number> {
  return { romantic: 0, freaky: 0, melancholy: 0, calm: 0, energetic: 0, aggressive: 0, dreamy: 0 };
}

/** Lowercase ASCII tokens of one line. Apostrophes are dropped so "don't" becomes "dont". */
function tokenize(text: string): string[] {
  return text.toLowerCase().replace(/['’]/g, "").split(/[^a-z]+/).filter((t) => t.length > 0);
}

/** Lexicon mood for a token, trying the raw word then simple suffix-stripped stems. */
function lookup(token: string): Scored | undefined {
  const direct = WORD_MOOD.get(token);
  if (direct) return direct;
  const candidates: string[] = [];
  if (token.endsWith("ied") && token.length > 4) candidates.push(`${token.slice(0, -3)}y`);
  if (token.endsWith("ing") && token.length > 5) candidates.push(token.slice(0, -3), `${token.slice(0, -3)}e`);
  if (token.endsWith("ed") && token.length > 4) candidates.push(token.slice(0, -2), `${token.slice(0, -1)}`);
  if (token.endsWith("s") && !token.endsWith("ss") && token.length > 3) candidates.push(token.slice(0, -1));
  for (const c of candidates) {
    const hit = WORD_MOOD.get(c);
    if (hit) return hit;
  }
  return undefined;
}

/** Per-mood lyric component (0..1). Repeated lines count once; density is hits per unique word. */
function lyricComponent(lyrics: Lyrics): { usable: boolean; scores: Record<Scored, number> } {
  const seen = new Set<string>();
  const hits = zeroScores();
  let words = 0;
  for (const line of lyrics.lines) {
    const tokens = tokenize(line.text);
    if (tokens.length === 0) continue;
    const key = tokens.join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    words += tokens.length;
    for (const t of tokens) {
      const m = lookup(t);
      if (m) hits[m]++;
    }
  }
  const scores = zeroScores();
  if (words < MIN_LYRIC_WORDS) return { usable: false, scores };
  for (const m of Object.keys(scores) as Scored[]) {
    if (hits[m] < MIN_HITS) continue;
    // Not clamped at 1, so two strong moods still differ by how strong they are.
    scores[m] = Math.min(LYRIC_CAP, hits[m] / words / DENSITY_FULL);
  }
  return { usable: true, scores };
}

/** Per-mood art component (0..1) from lightness, saturation and warmth. */
function artComponent(art: ArtStats): Record<Scored, number> {
  const lum = unit(art.luminance);
  const sat = unit(art.saturation);
  const warm = clamp(art.warmth, -1, 1);
  const warmth = unit(warm);
  const cool = unit(-warm);
  const dark = unit((0.45 - lum) / 0.45);
  const light = unit((lum - 0.45) / 0.3);
  const bright = unit((lum - 0.5) / 0.3);
  const lowSat = unit((0.35 - sat) / 0.35);
  const highSat = unit((sat - 0.3) / 0.4);
  const midLight = 1 - unit(Math.abs(lum - 0.55) / 0.3);
  return {
    // Dark and desaturated reads as melancholy. Dark and saturated reads as aggressive.
    melancholy: dark * (0.6 + 0.4 * lowSat),
    aggressive: dark * (0.25 + 0.75 * highSat) * (1 - 0.4 * warmth),
    // Bright and saturated reads as energetic.
    energetic: bright * highSat,
    // Warm and mid-light reads as romantic. Dark, warm and saturated (red-lit night covers) reads as freaky.
    romantic: warmth * midLight,
    freaky: dark * warmth * (0.6 + 0.4 * highSat),
    // Cool, light and low-saturation reads as dreamy (and, weaker, calm).
    dreamy: light * (0.6 * cool + 0.4 * lowSat),
    calm: 0.5 * light * (0.5 * cool + 0.5 * lowSat),
  };
}

/** Title keyword boosts, capped per mood. */
function titleComponent(track: Track | null): Record<Scored, number> {
  const scores = zeroScores();
  if (!track) return scores;
  for (const t of tokenize(track.title)) {
    const m = TITLE_HINTS[t];
    if (m) scores[m] = Math.min(TITLE_CAP, scores[m] + TITLE_WEIGHT);
  }
  return scores;
}

/**
 * Infers the song's mood from lyrics + art. Pure and deterministic.
 * With usable lyrics: lexicon density + 0.5 x art + title boosts, thresholds LYRIC_MIN / LYRIC_MARGIN.
 * Instrumental, missing or very short lyrics: art + title only, thresholds ART_MIN / ART_MARGIN.
 * Returns "neutral" when the best score is weak or too close to the runner-up.
 */
export function inferMood(lyrics: Lyrics | null, art: ArtStats | null, track: Track | null): Mood {
  const lyricData = lyrics && !lyrics.instrumental ? lyricComponent(lyrics) : null;
  const useLyrics = lyricData !== null && lyricData.usable;
  const lyricScores = useLyrics ? lyricData.scores : zeroScores();
  const artScores = art ? artComponent(art) : zeroScores();
  const titleScores = titleComponent(track);

  const ranked = (Object.keys(zeroScores()) as Scored[])
    .map((m) => ({
      mood: m,
      score: useLyrics
        ? lyricScores[m] + ART_WEIGHT * artScores[m] + titleScores[m]
        : artScores[m] + titleScores[m],
    }))
    .sort((a, b) => b.score - a.score);

  const best = ranked[0];
  const second = ranked[1];
  if (!best || !second) return "neutral";
  const min = useLyrics ? LYRIC_MIN : ART_MIN;
  const margin = useLyrics ? LYRIC_MARGIN : ART_MARGIN;
  if (best.score >= min && best.score - second.score >= margin) return best.mood;
  // Lyrics inconclusive: let the album art decide on its own.
  return useLyrics ? inferMood(null, art, track) : "neutral";
}
