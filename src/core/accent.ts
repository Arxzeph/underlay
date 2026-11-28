import { loadArtPixels, rgbToHsl } from "./mood";

const SAMPLE_PX = 48;
const HUE_BINS = 36;
/** Pixels less colorful than this (max - min channel) are greys and do not vote. */
const MIN_CHROMA = 0.08;
/** A cover needs at least this much colorful weight to have an accent (grey / B&W covers have none). */
const MIN_WEIGHT = 2;
/** The accent keeps its depth: vivid, mid lightness. The text is tinted from it in vars.ts. */
const OUT_MIN_S = 0.55;
const OUT_MAX_S = 0.95;
const OUT_MIN_L = 0.48;
const OUT_MAX_L = 0.62;

const memo = new Map<string, string | null>();

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const sector = Math.min(5, Math.floor(hp));
  const rgbByHue: Array<[number, number, number]> = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ];
  const [r, g, b] = rgbByHue[sector < 0 ? 0 : sector];
  const m = l - c / 2;
  const to = (v: number): string =>
    Math.round(Math.min(1, Math.max(0, v + m)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

/**
 * Picks the cover's signature color: every pixel votes for its hue with weight chroma^2, so the
 * colors that actually look vivid win (a dark red cover counts; a large grey background does not),
 * neighbouring hue bins are smoothed so one hue split across a bin edge still wins, and the result
 * keeps its depth instead of being washed out to a pastel.
 */
export function pickAccent(data: Uint8ClampedArray): string | null {
  const weight = new Float64Array(HUE_BINS);
  const rSum = new Float64Array(HUE_BINS);
  const gSum = new Float64Array(HUE_BINS);
  const bSum = new Float64Array(HUE_BINS);

  for (let i = 0; i < data.length; i += 4) {
    if ((data[i + 3] ?? 0) < 128) continue;
    const r = (data[i] ?? 0) / 255;
    const g = (data[i + 1] ?? 0) / 255;
    const b = (data[i + 2] ?? 0) / 255;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (chroma < MIN_CHROMA) continue;
    const { h } = rgbToHsl(r, g, b);
    const bin = Math.min(HUE_BINS - 1, Math.floor((h / 360) * HUE_BINS));
    const w = chroma * chroma;
    weight[bin] += w;
    rSum[bin] += r * w;
    gSum[bin] += g * w;
    bSum[bin] += b * w;
  }

  let best = -1;
  let bestScore = 0;
  for (let k = 0; k < HUE_BINS; k++) {
    const score = weight[k]! + 0.5 * (weight[(k + HUE_BINS - 1) % HUE_BINS]! + weight[(k + 1) % HUE_BINS]!);
    if (score > bestScore) {
      bestScore = score;
      best = k;
    }
  }
  if (best < 0 || weight[best]! < MIN_WEIGHT) return null;

  const w = weight[best]!;
  const hsl = rgbToHsl(rSum[best]! / w, gSum[best]! / w, bSum[best]! / w);
  const s = Math.min(OUT_MAX_S, Math.max(OUT_MIN_S, hsl.s));
  const l = Math.min(OUT_MAX_L, Math.max(OUT_MIN_L, hsl.l));
  return hslToHex(hsl.h, s, l);
}

async function computeAccent(url: string): Promise<string | null> {
  const pixels = await loadArtPixels(url, SAMPLE_PX);
  return pixels ? pickAccent(pixels) : null;
}

/**
 * Vivid accent color "#rrggbb" from album art, memoized per URL. Resolves null on any failure
 * (failures are not memoized, so a later call retries).
 */
export async function extractAccent(url: string): Promise<string | null> {
  const hit = memo.get(url);
  if (hit !== undefined) return hit;
  try {
    const color = await computeAccent(url);
    memo.set(url, color);
    return color;
  } catch {
    return null;
  }
}
