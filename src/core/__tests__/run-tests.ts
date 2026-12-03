/* Dependency-free test runner for the pure core modules. No Tauri imports. */
import type { Track } from "../../types";
import { pickAccent } from "../accent";
import { cleanTitle, normalize, primaryArtist } from "../clean-title";
import { censorScore } from "../lrclib";
import { parseLrc, plainToLines } from "../lrc-parser";
import { SLEW_MS, fillFrame, findActiveIndex, positionAt, reconcilePlayback, type TimedPlayback } from "../sync";
import { DEFAULT_SETTINGS, parseSettings } from "../../settings";

// Node's global process, declared locally because tsconfig has no node types.
declare const process: { exitCode: number | undefined };

interface TestCase {
  name: string;
  fn: () => void;
}

const tests: TestCase[] = [];
function test(name: string, fn: () => void): void {
  tests.push({ name, fn });
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

function eq<T>(actual: T, expected: T, msg = ""): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg} expected ${e} but got ${a}`.trim());
}

function approx(actual: number, expected: number, tolerance: number, msg = ""): void {
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(`${msg} expected ~${expected} (+/-${tolerance}) but got ${actual}`.trim());
  }
}

const TRACK: Track = {
  id: "t1",
  title: "Song",
  artists: ["Artist"],
  album: "Album",
  durationMs: 180000,
  albumArtUrl: null,
};

/* ---------------------------------------------------------------- parseLrc */

test("parseLrc: multiple timestamps on one line are expanded and sorted", () => {
  const lines = parseLrc("[01:40.10][00:12.30]Hello", 200000);
  eq(lines.length, 2);
  eq(lines[0].startMs, 12300, "first start");
  eq(lines[1].startMs, 100100, "second start");
  eq(lines[0].text, "Hello");
  eq(lines[1].text, "Hello");
  eq(lines.map((l) => l.index), [0, 1], "reindexed");
});

test("parseLrc: fractional digits of 1, 2 and 3 places", () => {
  const lines = parseLrc("[00:01.5]a\n[00:02.55]b\n[00:03.555]c", 60000);
  eq(lines.map((l) => l.startMs), [1500, 2550, 3555]);
});

test("parseLrc: offset tag shifts earlier for positive values", () => {
  const lines = parseLrc("[offset:+500]\n[00:10.00]a", 60000);
  eq(lines[0].startMs, 9500, "positive offset");
  const neg = parseLrc("[offset:-200]\n[00:10.00]a", 60000);
  eq(neg[0].startMs, 10200, "negative offset");
});

test("parseLrc: metadata tags are skipped", () => {
  const lines = parseLrc("[ar:Someone]\n[ti:Thing]\n[length: 03:00]\n[00:01.00]x", 60000);
  eq(lines.length, 1);
  eq(lines[0].text, "x");
});

test("parseLrc: enhanced word tags give real word timings", () => {
  const lines = parseLrc("[00:10.00]<00:10.00>Hel<00:10.50>lo <00:11.00>world", 20000);
  eq(lines.length, 1);
  const line = lines[0];
  eq(line.text, "Hello world");
  eq(line.wordsEstimated, false);
  eq(line.words.map((w) => w.text), ["Hel", "lo", "world"]);
  eq(line.words[1].startMs, 10500);
  eq(line.words[0].endMs, 10500, "word ends where next begins");
  eq(line.words[2].endMs, line.endMs, "last word ends at line end");
  eq(line.endMs, 18000, "last line capped at start + 8 s");
});

test("parseLrc: identical consecutive timestamps make the second a translation", () => {
  const lines = parseLrc("[00:05.00]Hola\n[00:05.00]Hello\n[00:09.00]Adios", 60000);
  eq(lines.length, 2);
  eq(lines[0].text, "Hola");
  eq(lines[0].translation, "Hello");
  eq(lines[1].text, "Adios");
  eq(lines[0].endMs, 9000, "endMs is next line start");
});

test("parseLrc: empty lines are kept as spacer lines with no words", () => {
  const lines = parseLrc("[00:01.00]a\n[00:04.00]\n[00:06.00]b", 60000);
  eq(lines.length, 3);
  eq(lines[1].text, "");
  eq(lines[1].words, []);
  eq(lines[0].endMs, 4000);
  eq(lines[2].startMs, 6000);
});

test("parseLrc: estimated word timings are weighted by length and capped", () => {
  const lines = parseLrc("[00:00.00]one two\n[00:30.00]next", 60000);
  const line = lines[0];
  eq(line.wordsEstimated, true);
  eq(line.words.length, 2);
  // 7 chars -> cap 7*180+400 = 1660 ms, weights 4 and 4 => 830 each.
  eq(line.words[0].startMs, 0);
  eq(line.words[0].endMs, 830);
  eq(line.words[1].endMs, 1660);
});

test("parseLrc: unknown duration gives a 5 s last line", () => {
  const lines = parseLrc("[00:01.00]only", 0);
  eq(lines[0].endMs, 6000);
});

test("parseLrc: out-of-order lines are sorted", () => {
  const lines = parseLrc("[00:09.00]c\n[00:01.00]a\n[00:05.00]b", 60000);
  eq(lines.map((l) => l.text), ["a", "b", "c"]);
});

test("plainToLines: collapses blank runs, leaves an intro, ends at the track end", () => {
  const lines = plainToLines("one\n\n\ntwo\nthree\n", 3000);
  eq(lines.map((l) => l.text), ["one", "", "two", "three"]);
  eq(lines[0].startMs > 0, true);
  eq(lines[3].endMs, 3000);
  eq(lines[0].wordsEstimated, true);
  for (let i = 1; i < lines.length; i++) eq(lines[i].startMs, lines[i - 1].endMs);
});

test("plainToLines: a 3:30 song starts singing after an intro, long lines get more time", () => {
  const lines = plainToLines("Hi\nThis is a much longer line of lyrics than the first\nEnd", 210000);
  eq(lines[0].startMs >= 4000 && lines[0].startMs <= 15000, true);
  const span = (i: number) => lines[i].endMs - lines[i].startMs;
  eq(span(1) > span(0), true);
});

test("fillFrame: unsynced lyrics advance on their estimated timings", () => {
  const lines = plainToLines("a\nb\nc\nd", 200000);
  const lyrics = { trackId: "t", synced: false, instrumental: false, lines, source: "cache" as const };
  const frame = { positionMs: 0, activeIndex: -1, lineProgress: 0, trackProgress: 0, isPlaying: true };
  fillFrame(frame, lines[2].startMs + 10, 200000, true, lyrics, 0);
  eq(frame.activeIndex, 2);
});

/* --------------------------------------------------------------- cleanTitle */

const CLEAN_CASES: Array<[string, string]> = [
  ["Song (feat. Someone)", "Song"],
  ["Song [feat. Other]", "Song"],
  ["Song ft. Third", "Song"],
  ["Song featuring Fourth", "Song"],
  ["Song - Remastered 2011", "Song"],
  ["Song (Remastered)", "Song"],
  ["Song - 2009 Remaster", "Song"],
  ["Song (Live at Wembley)", "Song"],
  ["Song - Radio Edit", "Song"],
  ["Song (Deluxe Edition)", "Song"],
  ["Song - Single Version", "Song"],
  ["Song (Mono)", "Song"],
  ["Song (Stereo)", "Song"],
  ['Song - From "Movie" Soundtrack', "Song"],
  ["Song   with    spaces", "Song with spaces"],
  ["Plain Title", "Plain Title"],
  ["Live and Let Die", "Live and Let Die"],
  ["Song (Part 2)", "Song (Part 2)"],
  ["(Live)", "(Live)"],
  ["Song (feat. A) - Remastered 2014", "Song"],
];

for (const [input, expected] of CLEAN_CASES) {
  test(`cleanTitle: ${JSON.stringify(input)} -> ${JSON.stringify(expected)}`, () => {
    eq(cleanTitle(input), expected);
  });
}

test("primaryArtist: first artist, featuring credits removed", () => {
  eq(primaryArtist(["Artist A", "B"]), "Artist A");
  eq(primaryArtist(["X feat. Y"]), "X");
  eq(primaryArtist(["Simon & Garfunkel"]), "Simon & Garfunkel");
  eq(primaryArtist([]), "");
});

test("normalize: strips diacritics and punctuation, lowercases", () => {
  eq(normalize("Beyoncé!"), "beyonce");
  eq(normalize(" Hello,  World "), "hello world");
});

/* ------------------------------------------------------------- findActiveIndex */

const LINES = parseLrc("[00:00.00]a\n[00:01.00]b\n[00:02.00]c", 3000);

test("findActiveIndex: before first line returns -1", () => {
  const lines = parseLrc("[00:01.00]a", 3000);
  eq(findActiveIndex(lines, 0, 0), -1);
});

test("findActiveIndex: boundaries are inclusive on startMs", () => {
  eq(findActiveIndex(LINES, 0, 0), 0);
  eq(findActiveIndex(LINES, 999, 0), 0);
  eq(findActiveIndex(LINES, 1000, 0), 1);
  eq(findActiveIndex(LINES, 2999, 1), 2);
});

test("findActiveIndex: hint forward, backward and out of range all give the same answer", () => {
  eq(findActiveIndex(LINES, 1500, 2), 1, "backward seek with stale hint");
  eq(findActiveIndex(LINES, 2500, 0), 2, "far forward with stale hint");
  eq(findActiveIndex(LINES, 1500, -5), 1, "negative hint");
  eq(findActiveIndex(LINES, 1500, 99), 1, "hint past end");
});

test("findActiveIndex: empty list and past-end position", () => {
  eq(findActiveIndex([], 100, 0), -1);
  eq(findActiveIndex(LINES, 1e9, 0), 2);
});

/* ------------------------------------------------------------------ positionAt */

test("positionAt: paused returns progress plus offset", () => {
  const pb: TimedPlayback = { track: TRACK, isPlaying: false, progressMs: 5000, sampledAt: 0 };
  eq(positionAt(pb, 99999, 0), 5000, "no elapsed time while paused");
  eq(positionAt(pb, 99999, 200), 5200, "offset applied");
});

test("positionAt: playing adds elapsed time since sample", () => {
  const pb: TimedPlayback = { track: TRACK, isPlaying: true, progressMs: 1000, sampledAt: 100 };
  eq(positionAt(pb, 600, 0), 1500);
  eq(positionAt(pb, 600, -300), 1200);
});

test("positionAt: clamps to [0, durationMs]", () => {
  const playing: TimedPlayback = { track: TRACK, isPlaying: true, progressMs: 179000, sampledAt: 0 };
  eq(positionAt(playing, 5000, 0), 180000, "upper clamp");
  const paused: TimedPlayback = { track: TRACK, isPlaying: false, progressMs: 0, sampledAt: 0 };
  eq(positionAt(paused, 0, -500), 0, "lower clamp");
});

/* ------------------------------------------------------------ drift smoothing */

function playing(progressMs: number, sampledAt: number, track: Track | null = TRACK): TimedPlayback {
  return { track, isPlaying: true, progressMs, sampledAt };
}

test("drift: small negative drift never steps backwards by more than 30 ms per frame", () => {
  // Model says 11000 at t=1000; poll says 10960 at t=1000 (drift -40 ms, a small backwards correction).
  const prev = playing(10000, 0);
  const next = reconcilePlayback(prev, { track: TRACK, isPlaying: true, progressMs: 10960, sampledAt: 1000 });
  let last = positionAt(next, 1000, 0);
  let worstBackstep = 0;
  for (let t = 1016; t <= 1000 + SLEW_MS + 200; t += 16) {
    const now = positionAt(next, t, 0);
    worstBackstep = Math.max(worstBackstep, last - now);
    last = now;
  }
  assert(worstBackstep <= 30, `backstep ${worstBackstep} ms in one frame`);
});

test("drift: small drift is slewed continuously (no jump at the poll instant)", () => {
  const prev = playing(10000, 0);
  const displayedBefore = positionAt(prev, 1000, 0);
  const next = reconcilePlayback(prev, { track: TRACK, isPlaying: true, progressMs: 11020, sampledAt: 1000 });
  approx(positionAt(next, 1000, 0), displayedBefore, 0.5, "continuous at poll");
});

test("drift: small drift converges to the new model after SLEW_MS", () => {
  const prev = playing(10000, 0);
  const next = reconcilePlayback(prev, { track: TRACK, isPlaying: true, progressMs: 11020, sampledAt: 1000 });
  approx(positionAt(next, 1000 + SLEW_MS, 0), 11020 + SLEW_MS, 0.5, "converged");
});

test("drift: large drift (>= 250 ms) snaps immediately", () => {
  const prev = playing(10000, 0);
  const next = reconcilePlayback(prev, { track: TRACK, isPlaying: true, progressMs: 12000, sampledAt: 1000 });
  eq(positionAt(next, 1000, 0), 12000, "snap to new position");
  eq(next.residual, undefined, "no residual after snap");
});

test("drift: pause and resume snap", () => {
  const prev = playing(10000, 0);
  const paused = reconcilePlayback(prev, { track: TRACK, isPlaying: false, progressMs: 10500, sampledAt: 1000 });
  eq(positionAt(paused, 5000, 0), 10500, "pause snaps");
  const resumed = reconcilePlayback(paused, { track: TRACK, isPlaying: true, progressMs: 10500, sampledAt: 6000 });
  eq(positionAt(resumed, 6000, 0), 10500, "resume snaps");
});

test("drift: track change snaps", () => {
  const prev = playing(10000, 0);
  const other: Track = { ...TRACK, id: "t2" };
  const next = reconcilePlayback(prev, { track: other, isPlaying: true, progressMs: 0, sampledAt: 1000 });
  eq(positionAt(next, 1000, 0), 0);
  eq(next.track?.id, "t2");
});

/* ------------------------------------------------------------------ runner */

/* ---------------- album accent ---------------- */
function image(fill: (i: number) => [number, number, number]): Uint8ClampedArray {
  const px = new Uint8ClampedArray(48 * 48 * 4);
  for (let i = 0; i < 48 * 48; i++) px.set([...fill(i), 255], i * 4);
  return px;
}
function hueOf(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

test("accent: dark red cover with a large teal background keeps its red", () => {
  // 30 % deep red, 70 % dull desaturated teal (The Idol-like).
  const hex = pickAccent(image((i) => (i % 10 < 3 ? [150, 12, 10] : [70, 95, 92])));
  if (!hex) throw new Error("expected an accent");
  const h = hueOf(hex);
  if (!(h < 20 || h > 340)) throw new Error(`expected red, got ${hex}`);
});

test("accent: grey / black-and-white cover has none", () => {
  eq(pickAccent(image((i) => (i % 2 ? [200, 200, 202] : [40, 40, 42]))), null);
});

test("lrclib: censorScore counts clean-edit marks, not normal hyphens", () => {
  eq(censorScore("mad as f-\nI give her d- when she acting up"), 2);
  eq(censorScore("f**k that, sh*t, [ __ ] off"), 3);
  eq(censorScore("mad as fuck\nwell-known twenty-one"), 0);
});

test("settings: old default mood fonts upgrade, custom picks stay", () => {
  const saved = { font: { mood: { fonts: { romantic: "Pinyon Script", calm: "Instrument Serif", dreamy: "Anton" } } } };
  const fonts = parseSettings(JSON.stringify(saved)).font.mood.fonts;
  eq(fonts.romantic, DEFAULT_SETTINGS.font.mood.fonts.romantic);
  eq(fonts.calm, DEFAULT_SETTINGS.font.mood.fonts.calm);
  eq(fonts.dreamy, "Anton");
});

let passed = 0;
const failures: string[] = [];
for (const t of tests) {
  try {
    t.fn();
    passed++;
  } catch (err) {
    failures.push(`${t.name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
for (const f of failures) console.log(`FAIL ${f}`);
console.log(`${passed}/${tests.length} tests passed`);
process.exitCode = failures.length > 0 ? 1 : 0;
