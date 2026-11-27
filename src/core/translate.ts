import { fetch } from "@tauri-apps/plugin-http";
import type { Lyrics, LyricLine } from "../types";

const ENDPOINT = "https://translate.googleapis.com/translate_a/single";
const MAX_CHUNK_CHARS = 4000;
/** True when the text contains script beyond Latin (after excluding whitespace, punctuation, digits). */
const NON_LATIN = /[^\s\p{P}\d\p{Script=Latin}]/u;

export interface TranslationItem {
  /** Translation, present only when it differs from the original. */
  t?: string;
  /** Romanization, present only for non-Latin originals whose romanization differs. */
  r?: string;
}

export interface TranslateResult {
  /** One entry per input text; null = nothing to add or request failed. */
  items: Array<TranslationItem | null>;
  /** False if any chunk failed (do not cache). */
  complete: boolean;
}

interface Parsed {
  translated: string[];
  romanized: string[] | null;
}

/** Parses the gtx response: translation pieces in data[0][*][0], romanization in the last data[0][*][3]. */
function parseGtx(data: unknown): Parsed | null {
  if (!Array.isArray(data)) return null;
  const segs: unknown = data[0];
  if (!Array.isArray(segs)) return null;

  let translated = "";
  let romanized: string | null = null;
  for (const seg of segs as unknown[]) {
    if (!Array.isArray(seg)) continue;
    const rom: unknown = seg[3];
    if (typeof rom === "string") {
      romanized = rom;
      continue;
    }
    const head: unknown = seg[0];
    if (typeof head === "string") translated += head;
  }
  if (translated.trim() === "") return null;
  return {
    translated: translated.replace(/\s+$/, "").split("\n"),
    romanized: romanized === null ? null : romanized.replace(/\s+$/, "").split("\n"),
  };
}

async function requestChunk(q: string, lang: string): Promise<Parsed | null> {
  const url = `${ENDPOINT}?client=gtx&sl=auto&tl=${encodeURIComponent(lang)}&dt=t&dt=rm&q=${encodeURIComponent(q)}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const body: unknown = await res.json();
  return parseGtx(body);
}

function toItem(original: string, translated: string | undefined, romanized: string | undefined): TranslationItem | null {
  const item: TranslationItem = {};
  const orig = original.toLowerCase();
  const t = (translated ?? "").trim();
  if (t !== "" && t.toLowerCase() !== orig) item.t = t;
  const r = (romanized ?? "").trim();
  if (r !== "" && r.toLowerCase() !== orig && NON_LATIN.test(original)) item.r = r;
  return item.t !== undefined || item.r !== undefined ? item : null;
}

/**
 * Translates and romanizes non-empty lines via the unofficial gtx endpoint. Lines are batched
 * (joined with "\n", chunks under MAX_CHUNK_CHARS). Never throws; failures produce null items.
 */
export async function translateLines(texts: readonly string[], lang: string): Promise<TranslateResult> {
  const items: Array<TranslationItem | null> = texts.map(() => null);
  const chunks: number[][] = [];
  let current: number[] = [];
  let size = 0;
  texts.forEach((raw, i) => {
    const t = raw.trim();
    if (t === "") return;
    if (current.length > 0 && size + t.length + 1 > MAX_CHUNK_CHARS) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(i);
    size += t.length + 1;
  });
  if (current.length > 0) chunks.push(current);

  let complete = true;
  for (const chunk of chunks) {
    const src = chunk.map((i) => texts[i].trim());
    try {
      const parsed = await requestChunk(src.join("\n"), lang);
      if (
        !parsed ||
        parsed.translated.length !== src.length ||
        (parsed.romanized !== null && parsed.romanized.length !== src.length)
      ) {
        complete = false;
        continue;
      }
      chunk.forEach((idx, k) => {
        items[idx] = toItem(src[k], parsed.translated[k], parsed.romanized?.[k]);
      });
    } catch {
      complete = false;
    }
  }
  return { items, complete };
}

/**
 * Returns a copy of `base` with translation/romanization applied per line. LRC-provided
 * translations are never overwritten. `base` itself is not mutated.
 */
export function applyTranslationItems(
  base: Lyrics,
  items: ReadonlyArray<TranslationItem | null>,
  opts: { translation: boolean; romanization: boolean },
): Lyrics {
  const lines = base.lines.map((line, i): LyricLine => {
    const item = items[i];
    if (!item) return line;
    const out: LyricLine = { ...line };
    if (opts.translation && item.t !== undefined && line.translation === undefined) out.translation = item.t;
    if (opts.romanization && item.r !== undefined) out.romanization = item.r;
    return out;
  });
  return { ...base, lines };
}
