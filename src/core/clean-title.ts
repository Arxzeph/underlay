/** Pure title/artist normalization helpers used for LRCLIB lookups. No runtime dependencies. */

const FEAT_RE = /^(feat|ft|featuring)\b\.?/i;

/** Segments that describe a release version rather than the song title. */
const DESCRIPTOR_RE =
  /^((\d{4}\s+)?(digital\s+)?remaster(ed)?\b|live\b|deluxe\b|mono\b|stereo\b|radio edit\b|single version\b|album version\b|anniversary\b|bonus\b|explicit\b|from\s+["“”]|\d{4}\s+(mix|version|edit)\b|([\w'’.]+\s+)?(edit|version|mix)\b)/i;

function isDescriptor(segment: string): boolean {
  const t = segment.trim();
  return t !== "" && (FEAT_RE.test(t) || DESCRIPTOR_RE.test(t));
}

/**
 * Removes featuring credits, remaster/live/edition descriptors and trailing " - version" segments.
 * Falls back to the whitespace-collapsed input if cleaning would leave nothing.
 */
export function cleanTitle(input: string): string {
  let s = input.normalize("NFC").trim();

  // 1. Bracketed descriptors and featured artists: "(feat. X)", "[Live at ...]", "(Mono)".
  s = s.replace(/\s*[([]([^()[\]]*)[)\]]/g, (match: string, inner: string) =>
    isDescriptor(inner) ? "" : match,
  );

  // 2. Bare featuring tail: "Song feat. X".
  s = s.replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/i, "");

  // 3. Trailing " - descriptor" segments: "Song - 2009 Remaster", "Song - Radio Edit".
  const parts = s.split(/\s+[-–—]\s+/);
  let end = parts.length;
  while (end > 1 && isDescriptor(parts[end - 1])) end--;
  if (end < parts.length) s = parts.slice(0, end).join(" - ");

  // 4. Leftover dash debris and whitespace.
  s = s
    .replace(/\s*[-–—]\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();

  return s === "" ? input.replace(/\s+/g, " ").trim() : s;
}

/** Primary (first-listed) artist with any featuring credit removed. */
export function primaryArtist(artists: readonly string[]): string {
  const first = artists.length > 0 ? artists[0] : "";
  return first.replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/i, "").trim();
}

/** Lowercase, strip diacritics and punctuation, collapse whitespace. For comparisons only. */
export function normalize(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
