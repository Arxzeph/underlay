/*
 * Bundled font families. Importing this module registers the @font-face rules for both windows.
 * variable.css and static.css are generated from the @fontsource packages: latin + latin-ext (+ arabic for
 * Nastaliq) subsets, woff2 only, so the build does not emit unused formats.
 */
import "./variable.css";
import "./static.css";

export interface BundledFont {
  /** Exact CSS font-family name registered by the @font-face rules. */
  family: string;
  label: string;
  /** Short description shown in the picker. */
  character: string;
}

/** Fonts shipped with the app, listed first in the font picker. */
export const BUNDLED_FONTS: BundledFont[] = [
  { family: "Inter Variable", label: "Inter", character: "Neutral" },
  { family: "Fraunces Variable", label: "Fraunces", character: "Warm serif" },
  { family: "Playfair Display Variable", label: "Playfair Display", character: "Romantic, high contrast" },
  { family: "Instrument Serif", label: "Instrument Serif", character: "Calm editorial" },
  { family: "Space Grotesk Variable", label: "Space Grotesk", character: "Energetic" },
  { family: "Bricolage Grotesque Variable", label: "Bricolage Grotesque", character: "Bold, expressive" },
  { family: "Anton", label: "Anton", character: "Aggressive condensed" },
  { family: "Syne Variable", label: "Syne", character: "Dreamy, odd" },
  { family: "Bodoni Moda Variable", label: "Bodoni Moda", character: "Sultry fashion serif" },
  { family: "Caveat Variable", label: "Caveat", character: "Handwritten" },
  { family: "Noto Nastaliq Urdu", label: "Noto Nastaliq Urdu", character: "Urdu script" },
];
