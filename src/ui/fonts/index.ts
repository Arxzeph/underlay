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
  { family: "Cinzel Decorative", label: "Cinzel Decorative", character: "Gothic, vampiric capitals" },
  { family: "IM Fell English", label: "IM Fell English", character: "Haunted antique print" },
  { family: "Pinyon Script", label: "Pinyon Script", character: "Romantic copperplate" },
  { family: "Abril Fatface", label: "Abril Fatface", character: "Sultry fat didone" },
  { family: "Special Elite", label: "Special Elite", character: "Bitter typewriter" },
  { family: "Italiana", label: "Italiana", character: "Calm hairline" },
  { family: "Poiret One", label: "Poiret One", character: "Dreamy art deco" },
  { family: "Bungee", label: "Bungee", character: "Loud signage" },
  { family: "Pirata One", label: "Pirata One", character: "Aggressive blackletter" },
  { family: "Uncial Antiqua", label: "Uncial Antiqua", character: "Epic, legendary" },
  { family: "Texturina Variable", label: "Texturina", character: "Gothic blackletter serif, bold italic" },
  { family: "Grenze", label: "Grenze", character: "Sharp gothic serif, bold italic" },
  { family: "Lobster Two", label: "Lobster Two", character: "Bold script" },
  { family: "Sansita", label: "Sansita", character: "Fat display, black italic" },
  { family: "Exo 2 Variable", label: "Exo 2", character: "Hard techno, black italic" },
  { family: "Josefin Sans Variable", label: "Josefin Sans", character: "Art deco, bold italic" },
  { family: "Cormorant Variable", label: "Cormorant", character: "Light classic, bold italic" },
  { family: "Noto Nastaliq Urdu", label: "Noto Nastaliq Urdu", character: "Urdu script" },
];
