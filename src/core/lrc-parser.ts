import type { LyricLine, LyricWord } from "../types";

/** A timed line before word timing and indexing are resolved. Times are absolute ms. */
export interface LineEntry {
  startMs: number;
  text: string;
  /** Pre-supplied translation (demo data). LRC lines get one via identical-timestamp merging. */
  translation?: string;
  romanization?: string;
  /** Real word timings from enhanced LRC (A2 `<mm:ss.xx>` tags). */
  enhanced?: Array<{ startMs: number; text: string }> | null;
}

const LEAD_TS = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/y;
const WORD_TAG = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
const OFFSET_TAG = /^\s*\[offset:\s*([+-]?\d+)\s*\]/im;

const WORD_GAP_MS = 180;
const WORD_BASE_MS = 400;
const MAX_LAST_LINE_MS = 8000;
const DEFAULT_LAST_LINE_MS = 5000;
const PLAIN_SLOT_FALLBACK_MS = 4000;

function fracToMs(frac: string | undefined): number {
  if (frac === undefined || frac === "") return 0;
  const n = Number(frac);
  if (frac.length === 1) return n * 100; // tenths
  if (frac.length === 2) return n * 10; // hundredths
  return n; // thousandths
}

function tagToMs(min: string, sec: string, frac: string | undefined): number {
  return Number(min) * 60000 + Number(sec) * 1000 + fracToMs(frac);
}

/**
 * Estimates word timings for a line: the line duration (capped) is split across words
 * weighted by character length (+1 for the separating space).
 */
export function estimateWords(text: string, startMs: number, endMs: number, durationMs: number): LyricWord[] {
  const parts = text.split(/\s+/).filter((p) => p.length > 0);
  if (parts.length === 0) return [];
  const caps = [Math.max(0, endMs - startMs), text.length * WORD_GAP_MS + WORD_BASE_MS];
  if (durationMs > 0) caps.push(0.9 * durationMs);
  const lineDur = Math.min(...caps);
  const weights = parts.map((p) => p.length + 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const words: LyricWord[] = [];
  let t = startMs;
  parts.forEach((p, i) => {
    const next = i === parts.length - 1 ? startMs + lineDur : t + (lineDur * weights[i]) / total;
    words.push({ text: p, startMs: Math.round(t), endMs: Math.round(next) });
    t = next;
  });
  return words;
}

function lastLineEnd(startMs: number, durationMs: number): number {
  if (durationMs > 0) return Math.max(startMs, Math.min(durationMs, startMs + MAX_LAST_LINE_MS));
  return startMs + DEFAULT_LAST_LINE_MS;
}

function enhancedWords(enh: ReadonlyArray<{ startMs: number; text: string }>, endMs: number): LyricWord[] {
  const sorted = [...enh].sort((a, b) => a.startMs - b.startMs);
  return sorted.map((w, i) => {
    const start = Math.max(0, w.startMs);
    const nextStart = i + 1 < sorted.length ? sorted[i + 1].startMs : endMs;
    return { text: w.text, startMs: start, endMs: Math.max(start, nextStart) };
  });
}

/**
 * Sorts entries, merges identical-timestamp consecutive lines (second becomes the first's
 * translation), derives end times and word timings, and re-indexes.
 */
export function buildLines(input: readonly LineEntry[], durationMs: number): LyricLine[] {
  const sorted = input
    .map((e) => ({ ...e, startMs: Math.max(0, Math.round(e.startMs)) }))
    .sort((a, b) => a.startMs - b.startMs);

  const merged: LineEntry[] = [];
  for (const e of sorted) {
    const prev = merged.length > 0 ? merged[merged.length - 1] : undefined;
    if (
      prev &&
      prev.startMs === e.startMs &&
      prev.text !== "" &&
      e.text !== "" &&
      e.text !== prev.text &&
      prev.translation === undefined
    ) {
      prev.translation = e.text;
      continue;
    }
    merged.push(e);
  }

  return merged.map((e, i): LyricLine => {
    const next = i + 1 < merged.length ? merged[i + 1] : undefined;
    const endMs = next ? Math.max(e.startMs, next.startMs) : lastLineEnd(e.startMs, durationMs);
    const hasReal = e.text !== "" && e.enhanced !== undefined && e.enhanced !== null && e.enhanced.length > 0;
    const words =
      e.text === ""
        ? []
        : hasReal
          ? enhancedWords(e.enhanced ?? [], endMs)
          : estimateWords(e.text, e.startMs, endMs, durationMs);
    const line: LyricLine = {
      index: i,
      startMs: e.startMs,
      endMs,
      text: e.text,
      words,
      // Empty spacer lines have no timings to estimate; reported as estimated for uniformity.
      wordsEstimated: !hasReal,
    };
    if (e.translation !== undefined) line.translation = e.translation;
    if (e.romanization !== undefined) line.romanization = e.romanization;
    return line;
  });
}

/**
 * Parses LRC text (synced). Supports multi-timestamp lines, [offset:] (positive = earlier),
 * metadata tags, A2 enhanced word tags, identical-timestamp translations and empty lines.
 */
export function parseLrc(text: string, durationMs: number): LyricLine[] {
  const offsetMatch = OFFSET_TAG.exec(text);
  const offsetMs = offsetMatch ? Number(offsetMatch[1]) : 0;
  const entries: LineEntry[] = [];

  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith("[")) continue;

    const stamps: number[] = [];
    let pos = 0;
    for (;;) {
      LEAD_TS.lastIndex = pos;
      const m = LEAD_TS.exec(line);
      if (!m) break;
      stamps.push(tagToMs(m[1], m[2], m[3]));
      pos = LEAD_TS.lastIndex;
    }
    if (stamps.length === 0) continue; // metadata like [ar:...] or stray text

    const rest = line.slice(pos);
    const tags = [...rest.matchAll(WORD_TAG)];
    let plain = rest.trim();
    let enhanced: Array<{ startMs: number; text: string }> | null = null;

    if (tags.length > 0) {
      plain = rest.replace(WORD_TAG, "").trim();
      const words: Array<{ startMs: number; text: string }> = [];
      const lead = rest.slice(0, tags[0].index ?? 0).trim();
      if (lead) words.push({ startMs: stamps[0], text: lead });
      tags.forEach((tag, i) => {
        const start = (tag.index ?? 0) + tag[0].length;
        const end = i + 1 < tags.length ? (tags[i + 1].index ?? rest.length) : rest.length;
        const word = rest.slice(start, end).trim();
        if (word) words.push({ startMs: tagToMs(tag[1], tag[2], tag[3]), text: word });
      });
      enhanced = words;
    }

    for (const s of stamps) {
      entries.push({
        startMs: s - offsetMs,
        text: plain,
        enhanced: enhanced ? enhanced.map((w) => ({ startMs: w.startMs - offsetMs, text: w.text })) : null,
      });
    }
  }

  return buildLines(entries, durationMs);
}

/**
 * Converts plain (unsynced) lyrics to lines spread evenly across durationMs.
 * Blank lines are kept as spacers (consecutive blanks collapsed). Word timings are estimated.
 */
function clampMs(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** Plain (unsynced) lyrics as lines with estimated timings across the track. */
export function plainToLines(text: string, durationMs: number): LyricLine[] {
  const kept: string[] = [];
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const l = raw.trim();
    if (l === "" && (kept.length === 0 || kept[kept.length - 1] === "")) continue;
    kept.push(l);
  }
  while (kept.length > 0 && kept[kept.length - 1] === "") kept.pop();
  if (kept.length === 0) return [];

  const total = durationMs > 0 ? durationMs : kept.length * PLAIN_SLOT_FALLBACK_MS;
  // Songs rarely start singing at 0:00 or stop at the very end: leave room for an intro and an
  // outro, then give each line time in proportion to its length (stanza breaks get a short beat).
  const intro = durationMs > 0 ? Math.min(total * 0.15, clampMs(total * 0.08, 4000, 15000)) : 0;
  const outro = durationMs > 0 ? Math.min(total * 0.1, clampMs(total * 0.06, 3000, 12000)) : 0;
  const weights = kept.map((t) => (t === "" ? 0.6 : 1 + Math.min(t.length, 80) / 30));
  const sum = weights.reduce((a, b) => a + b, 0);
  const body = total - intro - outro;
  let at = intro;
  return kept.map((t, i): LyricLine => {
    const startMs = Math.round(at);
    at += (body * weights[i]!) / sum;
    // The last line holds through the outro.
    const endMs = i === kept.length - 1 ? Math.round(total) : Math.round(at);
    return {
      index: i,
      startMs,
      endMs,
      text: t,
      words: t === "" ? [] : estimateWords(t, startMs, endMs, durationMs),
      wordsEstimated: true,
    };
  });
}
