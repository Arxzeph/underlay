import { colorField, dropdown, row, slider, toggle } from "../controls";
import { fontCombo } from "../font-combo";
import type { Ctx } from "../context";
import { section, subhead } from "../context";
import type { Mood, Settings } from "../../../types";

const WEIGHTS: { value: number; label: string }[] = [
  { value: 100, label: "Thin" },
  { value: 200, label: "ExtraLight" },
  { value: 300, label: "Light" },
  { value: 400, label: "Regular" },
  { value: 500, label: "Medium" },
  { value: 600, label: "SemiBold" },
  { value: 700, label: "Bold" },
  { value: 800, label: "ExtraBold" },
  { value: 900, label: "Black" },
];

/** Row helper that registers a dimming rule. */
function rowIf(ctx: Ctx, label: string, control: HTMLElement, when?: (s: Settings) => boolean, hint?: string): HTMLElement {
  const r = row(label, control, hint);
  if (when) ctx.enableWhen(r, () => when(ctx.get()));
  return r;
}

type MoodKey = Exclude<Mood, "neutral">;

const MOOD_ROWS: { mood: MoodKey; label: string }[] = [
  { mood: "calm", label: "Calm" },
  { mood: "melancholy", label: "Melancholy" },
  { mood: "romantic", label: "Romantic" },
  { mood: "freaky", label: "Freaky" },
  { mood: "energetic", label: "Energetic" },
  { mood: "aggressive", label: "Aggressive" },
  { mood: "dreamy", label: "Dreamy" },
  { mood: "gothic", label: "Gothic" },
  { mood: "haunted", label: "Haunted" },
  { mood: "heartbreak", label: "Heartbreak" },
  { mood: "triumphant", label: "Triumphant" },
];

/** Text section: font, weight, size, spacing, italic, then per-mood fonts. */
export function textSection(ctx: Ctx): HTMLElement {
  const s = ctx.get();
  const moodRows = MOOD_ROWS.map(({ mood, label }) =>
    rowIf(
      ctx,
      label,
      fontCombo(s.font.mood.fonts[mood], (v) => ctx.commit((x) => (x.font.mood.fonts[mood] = v))),
      (x) => x.font.mood.enabled,
    ),
  );
  return section(
    "text",
    "Text",
    rowIf(
      ctx,
      "Font",
      fontCombo(s.font.family, (v) => ctx.commit((x) => (x.font.family = v))),
      undefined,
      "Used when no mood is detected or mood fonts are off",
    ),
    rowIf(
      ctx,
      "Weight",
      dropdown(s.font.weight, WEIGHTS, (v) => ctx.commit((x) => (x.font.weight = v)), "font weight"),
    ),
    rowIf(
      ctx,
      "Size",
      slider({ value: s.font.sizePx, min: 12, max: 96, step: 1, unit: "px", onInput: (v) => ctx.commit((x) => (x.font.sizePx = v)) }).el,
    ),
    rowIf(
      ctx,
      "Letter spacing",
      slider({
        value: s.font.letterSpacingEm,
        min: -0.1,
        max: 0.3,
        step: 0.01,
        unit: "em",
        decimals: 2,
        onInput: (v) => ctx.commit((x) => (x.font.letterSpacingEm = v)),
      }).el,
    ),
    rowIf(
      ctx,
      "Line height",
      slider({
        value: s.font.lineHeight,
        min: 0.9,
        max: 2.4,
        step: 0.05,
        unit: "",
        decimals: 2,
        onInput: (v) => ctx.commit((x) => (x.font.lineHeight = v)),
      }).el,
    ),
    rowIf(ctx, "Italic", toggle(s.font.italic, "italic", (v) => ctx.commit((x) => (x.font.italic = v)))),
    subhead("Mood"),
    rowIf(
      ctx,
      "Match font to song mood",
      toggle(s.font.mood.enabled, "match font to song mood", (v) => ctx.commit((x) => (x.font.mood.enabled = v))),
      undefined,
      "Guessed from the lyrics and album colors",
    ),
    ...moodRows,
  );
}

/** Color section: base colors, opacity, shadow, glow, outline. */
export function colorSection(ctx: Ctx): HTMLElement {
  const s = ctx.get();
  const c = s.colors;
  return section(
    "color",
    "Color",
    rowIf(ctx, "Active", colorField(c.active, (v) => ctx.commit((x) => (x.colors.active = v)))),
    rowIf(ctx, "Inactive", colorField(c.inactive, (v) => ctx.commit((x) => (x.colors.inactive = v)))),
    rowIf(ctx, "Next", colorField(c.next, (v) => ctx.commit((x) => (x.colors.next = v)))),
    rowIf(
      ctx,
      "Inactive opacity",
      slider({ value: c.inactiveOpacity, min: 0, max: 1, step: 0.01, unit: "", decimals: 2, onInput: (v) => ctx.commit((x) => (x.colors.inactiveOpacity = v)) }).el,
    ),
    rowIf(
      ctx,
      "Widget opacity",
      slider({ value: c.opacity, min: 0, max: 1, step: 0.01, unit: "", decimals: 2, onInput: (v) => ctx.commit((x) => (x.colors.opacity = v)) }).el,
    ),
    rowIf(
      ctx,
      "Use album accent",
      toggle(c.useAlbumAccent, "use album accent", (v) => ctx.commit((x) => (x.colors.useAlbumAccent = v))),
      undefined,
      "Tints the text toward the album art color and lets the glow carry it",
    ),
    subhead("Shadow"),
    rowIf(ctx, "Shadow", toggle(c.shadow.enabled, "shadow", (v) => ctx.commit((x) => (x.colors.shadow.enabled = v)))),
    rowIf(ctx, "Shadow color", colorField(c.shadow.color, (v) => ctx.commit((x) => (x.colors.shadow.color = v))), (x) => x.colors.shadow.enabled),
    rowIf(
      ctx,
      "Shadow blur",
      slider({ value: c.shadow.blurPx, min: 0, max: 40, step: 1, unit: "px", onInput: (v) => ctx.commit((x) => (x.colors.shadow.blurPx = v)) }).el,
      (x) => x.colors.shadow.enabled,
    ),
    rowIf(
      ctx,
      "Shadow offset X",
      slider({ value: c.shadow.offsetX, min: -20, max: 20, step: 1, unit: "px", onInput: (v) => ctx.commit((x) => (x.colors.shadow.offsetX = v)) }).el,
      (x) => x.colors.shadow.enabled,
    ),
    rowIf(
      ctx,
      "Shadow offset Y",
      slider({ value: c.shadow.offsetY, min: -20, max: 20, step: 1, unit: "px", onInput: (v) => ctx.commit((x) => (x.colors.shadow.offsetY = v)) }).el,
      (x) => x.colors.shadow.enabled,
    ),
    rowIf(
      ctx,
      "Shadow opacity",
      slider({ value: c.shadow.opacity, min: 0, max: 1, step: 0.01, unit: "", decimals: 2, onInput: (v) => ctx.commit((x) => (x.colors.shadow.opacity = v)) }).el,
      (x) => x.colors.shadow.enabled,
    ),
    subhead("Glow"),
    rowIf(ctx, "Glow", toggle(c.glow.enabled, "glow", (v) => ctx.commit((x) => (x.colors.glow.enabled = v)))),
    rowIf(ctx, "Glow color", colorField(c.glow.color, (v) => ctx.commit((x) => (x.colors.glow.color = v))), (x) => x.colors.glow.enabled),
    rowIf(
      ctx,
      "Glow uses accent",
      toggle(c.glow.useAccent, "glow uses accent", (v) => ctx.commit((x) => (x.colors.glow.useAccent = v))),
      (x) => x.colors.glow.enabled,
    ),
    rowIf(
      ctx,
      "Glow radius",
      slider({ value: c.glow.radiusPx, min: 0, max: 60, step: 1, unit: "px", onInput: (v) => ctx.commit((x) => (x.colors.glow.radiusPx = v)) }).el,
      (x) => x.colors.glow.enabled,
    ),
    rowIf(
      ctx,
      "Glow opacity",
      slider({ value: c.glow.opacity, min: 0, max: 1, step: 0.01, unit: "", decimals: 2, onInput: (v) => ctx.commit((x) => (x.colors.glow.opacity = v)) }).el,
      (x) => x.colors.glow.enabled,
    ),
    subhead("Outline"),
    rowIf(ctx, "Outline", toggle(c.outline.enabled, "outline", (v) => ctx.commit((x) => (x.colors.outline.enabled = v)))),
    rowIf(ctx, "Outline color", colorField(c.outline.color, (v) => ctx.commit((x) => (x.colors.outline.color = v))), (x) => x.colors.outline.enabled),
    rowIf(
      ctx,
      "Outline width",
      slider({ value: c.outline.widthPx, min: 0, max: 4, step: 0.5, unit: "px", onInput: (v) => ctx.commit((x) => (x.colors.outline.widthPx = v)) }).el,
      (x) => x.colors.outline.enabled,
    ),
  );
}
