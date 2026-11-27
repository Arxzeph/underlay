import { fetch } from "@tauri-apps/plugin-http";

const SAMPLE_PX = 48;
const HUE_BINS = 24;
/** Pixels below this saturation are greys and do not vote. */
const MIN_SAT = 0.15;
const MIN_L = 0.25;
const MAX_L = 0.8;
/** Output lightness floor so the accent reads on a dark wallpaper. */
const OUT_MIN_L = 0.62;

const memo = new Map<string, string | null>();

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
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

/** Picks the most saturated hue bin (score = saturation sum, i.e. mean saturation * count). */
function pickAccent(data: Uint8ClampedArray): string | null {
  const count = new Float64Array(HUE_BINS);
  const satSum = new Float64Array(HUE_BINS);
  const rSum = new Float64Array(HUE_BINS);
  const gSum = new Float64Array(HUE_BINS);
  const bSum = new Float64Array(HUE_BINS);

  for (let i = 0; i < data.length; i += 4) {
    if ((data[i + 3] ?? 0) < 128) continue;
    const r = (data[i] ?? 0) / 255;
    const g = (data[i + 1] ?? 0) / 255;
    const b = (data[i + 2] ?? 0) / 255;
    const { h, s, l } = rgbToHsl(r, g, b);
    if (s < MIN_SAT || l < MIN_L || l > MAX_L) continue;
    const bin = Math.min(HUE_BINS - 1, Math.floor((h / 360) * HUE_BINS));
    count[bin] += 1;
    satSum[bin] += s;
    rSum[bin] += r;
    gSum[bin] += g;
    bSum[bin] += b;
  }

  let best = -1;
  let bestScore = 0;
  for (let k = 0; k < HUE_BINS; k++) {
    if (satSum[k] > bestScore) {
      bestScore = satSum[k];
      best = k;
    }
  }
  if (best < 0) return null;

  const n = count[best];
  const hsl = rgbToHsl(rSum[best] / n, gSum[best] / n, bSum[best] / n);
  return hslToHex(hsl.h, Math.max(hsl.s, MIN_SAT), Math.max(hsl.l, OUT_MIN_L));
}

async function computeAccent(url: string): Promise<string | null> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`album art HTTP ${res.status}`);
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(SAMPLE_PX, SAMPLE_PX);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, SAMPLE_PX, SAMPLE_PX);
    return pickAccent(ctx.getImageData(0, 0, SAMPLE_PX, SAMPLE_PX).data);
  } finally {
    bitmap.close();
  }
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
