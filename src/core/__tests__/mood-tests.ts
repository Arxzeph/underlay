/* Dependency-free tests for mood inference. No Tauri imports. Run: npx --yes tsx src/core/__tests__/mood-tests.ts */
import type { Lyrics, LyricLine, Mood, Track } from "../../types";
import { analyzeArt, inferMood, type ArtStats } from "../mood";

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

function eq<T>(actual: T, expected: T, msg = ""): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg} expected ${e} but got ${a}`.trim());
}

const TRACK: Track = {
  id: "t1",
  title: "Song",
  artists: ["Artist"],
  album: "Album",
  durationMs: 180000,
  albumArtUrl: null,
};

function trackTitled(title: string): Track {
  return { ...TRACK, title };
}

/** Builds a Lyrics object from plain lines (one entry per line, in order). */
function lyricsOf(lines: string[], instrumental = false): Lyrics {
  const out: LyricLine[] = lines.map((text, index) => ({
    index,
    startMs: index * 3000,
    endMs: index * 3000 + 3000,
    text,
    words: [],
    wordsEstimated: true,
  }));
  return { trackId: "t1", synced: false, instrumental, lines: out, source: "lrclib-get" };
}

const SAD = [
  "I'm so sad and lonely tonight",
  "Tears keep falling, I cry alone",
  "The pain is still there, I miss you",
  "You left and everything feels broken",
  "I'm empty, lost, and full of grief",
  "Goodbye my love, I hurt inside",
];

const LOVE = [
  "Baby you are my heart and my kiss",
  "I adore you darling, forever yours",
  "Hold me close, sweetheart, we belong together",
  "Your beautiful touch, my beloved lover",
  "Romance and love, every single day",
];

const PARTY = [
  "Turn up the music and dance tonight",
  "Jump and shake, we party all night long",
  "Let's celebrate, the beat is loud and wild",
  "Dancing in the club, feel the bass and groove",
];

const VIOLENT = [
  "I will kill you and watch you bleed",
  "Fight me, punch and smash the enemy",
  "Rage and fury, the war has begun",
  "Scream, shoot, and destroy everything",
  "Blood on the knife, revenge is mine",
];

const NEUTRAL_TEXT = [
  "The table is by the window",
  "We walked down the road past the town",
  "A bus came round the corner at noon",
  "Someone left a cup on the counter",
];

const BRIGHT_SATURATED: ArtStats = { luminance: 0.7, saturation: 0.8, warmth: 0.6 };
const DARK_DESATURATED: ArtStats = { luminance: 0.12, saturation: 0.05, warmth: -0.2 };
const MID_GREY: ArtStats = { luminance: 0.5, saturation: 0.1, warmth: 0 };

test("sad lyrics -> melancholy", () => {
  eq(inferMood(lyricsOf(SAD), null, TRACK), "melancholy");
});

test("love lyrics -> romantic", () => {
  eq(inferMood(lyricsOf(LOVE), null, TRACK), "romantic");
});

test("party lyrics -> energetic", () => {
  eq(inferMood(lyricsOf(PARTY), null, TRACK), "energetic");
});

test("violent lyrics -> aggressive", () => {
  eq(inferMood(lyricsOf(VIOLENT), null, TRACK), "aggressive");
});

test("weak mixed signal -> neutral", () => {
  // Equal sad and romantic hits (2 each) over the same word count: a tie, so neutral.
  const tied = ["Tears and pain", "Baby and heart", ...NEUTRAL_TEXT];
  eq(inferMood(lyricsOf(tied), null, TRACK), "neutral");
});

test("no lyric hits and no art -> neutral", () => {
  eq(inferMood(lyricsOf(NEUTRAL_TEXT), null, TRACK), "neutral");
  eq(inferMood(null, null, null), "neutral");
});

test("chorus repeated many times does not dominate", () => {
  const chorus = "Tears tears, I cry, so sad";
  const lines = [...PARTY, ...Array.from({ length: 12 }, () => chorus)];
  eq(inferMood(lyricsOf(lines), null, TRACK), "energetic");
});

test("bedroom lyrics -> freaky", () => {
  const lines = [
    "Girl take it off, slide out them sheets",
    "Your body on my body, grind it slow",
    "Lips on my neck, I can taste you",
    "Wet like the rain on the hotel window",
    "Arch your back, I'm deep in it",
    "We don't need a bed tonight",
  ];
  eq(inferMood(lyricsOf(lines), null, TRACK), "freaky");
});

test("art only: dark, warm and saturated (red night cover) -> freaky", () => {
  eq(inferMood(null, { luminance: 0.14, saturation: 0.7, warmth: 0.9 }, TRACK), "freaky");
});

test("a love song stays romantic, not freaky", () => {
  const lines = ["I love you more each day", "You hold my heart forever", "Darling, kiss me sweet", "My beloved, my honey", "Together, my love"];
  eq(inferMood(lyricsOf(lines), null, TRACK), "romantic");
});

test("stemmed forms match the lexicon (crying, cried, loved)", () => {
  const lines = ["She was crying all night", "He cried and cried", "I loved you then", "Tears again", "Still crying here", "Lonely roads"];
  eq(inferMood(lyricsOf(lines), null, TRACK), "melancholy");
});

test("romanized Urdu/Hindi words are recognised", () => {
  const lines = ["Dard bhari yaad, dil toota", "Aansu behte rahe, tanha raat", "Judaai ka gham"];
  eq(inferMood(lyricsOf(lines), null, TRACK), "melancholy");
});

test("instrumental lyrics fall back to art only", () => {
  eq(inferMood(lyricsOf(PARTY, true), BRIGHT_SATURATED, TRACK), "energetic");
  eq(inferMood(lyricsOf(PARTY, true), null, TRACK), "neutral");
});

test("art only: bright and saturated -> energetic", () => {
  eq(inferMood(null, BRIGHT_SATURATED, TRACK), "energetic");
});

test("art only: dark and desaturated -> melancholy", () => {
  eq(inferMood(null, DARK_DESATURATED, TRACK), "melancholy");
});

test("art only: mid grey -> neutral", () => {
  eq(inferMood(null, MID_GREY, TRACK), "neutral");
});

test("title keywords add a small weight when lyrics are neutral", () => {
  eq(inferMood(lyricsOf(NEUTRAL_TEXT), null, trackTitled("Midnight Dance Party")), "energetic");
});

test("deterministic: same inputs give the same mood", () => {
  const a = inferMood(lyricsOf(SAD), DARK_DESATURATED, TRACK);
  const b = inferMood(lyricsOf(SAD), DARK_DESATURATED, TRACK);
  eq(a, b);
});

test("art can break a tie between lyric moods", () => {
  const lines = ["Love and heart", "Dance tonight, party", "Sweet kiss and dance", "Baby, dance, jump, love, heart"];
  const withWarmLight = inferMood(lyricsOf(lines), { luminance: 0.55, saturation: 0.4, warmth: 0.8 }, TRACK);
  eq<Mood>(withWarmLight, "romantic");
});

/* ------------------------------------------------------------------ runner */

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

// Outside Tauri there is no HTTP plugin, so analyzeArt must resolve null rather than throw.
const artResult = await analyzeArt("https://example.invalid/cover.jpg");
if (artResult !== null) failures.push("analyzeArt outside Tauri: expected null");
else passed++;

for (const f of failures) console.log(`FAIL ${f}`);
console.log(`${passed}/${tests.length + 1} tests passed`);
process.exitCode = failures.length > 0 ? 1 : 0;
