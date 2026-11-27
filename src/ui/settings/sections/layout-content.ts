import { row, segmented, slider, textField, toggle } from "../controls";
import type { Ctx } from "../context";
import { section } from "../context";
import type { Settings } from "../../../types";

/** Row helper that registers a dimming rule. */
function rowIf(ctx: Ctx, label: string, control: HTMLElement, when?: (s: Settings) => boolean, hint?: string): HTMLElement {
  const r = row(label, control, hint);
  if (when) ctx.enableWhen(r, () => when(ctx.get()));
  return r;
}

/** Layout section: display mode, scroll window size, screen-side following, alignment, inactive scale. */
export function layoutSection(ctx: Ctx): HTMLElement {
  const s = ctx.get();
  const d = s.display;
  return section(
    "layout",
    "Layout",
    rowIf(
      ctx,
      "Mode",
      segmented<Settings["display"]["mode"]>(
        d.mode,
        [
          { value: "single", label: "Single" },
          { value: "focus", label: "Focus" },
          { value: "scroll", label: "Scroll" },
          { value: "kinetic", label: "Word by word" },
        ],
        (v) => ctx.commit((x) => (x.display.mode = v)),
        "display mode",
      ),
    ),
    rowIf(
      ctx,
      "Visible lines",
      slider({
        value: d.visibleLines,
        min: 3,
        max: 15,
        step: 2,
        unit: "",
        onInput: (v) => ctx.commit((x) => (x.display.visibleLines = v)),
      }).el,
      (x) => x.display.mode === "scroll",
      "Scroll mode only",
    ),
    rowIf(
      ctx,
      "Follow screen side",
      toggle(d.followScreenSide, "follow screen side", (v) => ctx.commit((x) => (x.display.followScreenSide = v))),
      undefined,
      "Text aligns toward the nearest screen edge",
    ),
    rowIf(
      ctx,
      "Alignment",
      segmented<Settings["display"]["align"]>(
        d.align,
        [
          { value: "left", label: "Left" },
          { value: "center", label: "Center" },
          { value: "right", label: "Right" },
        ],
        (v) => ctx.commit((x) => (x.display.align = v)),
        "alignment",
      ),
      (x) => !x.display.followScreenSide,
      "Used when Follow screen side is off",
    ),
    rowIf(
      ctx,
      "Inactive scale",
      slider({
        value: d.inactiveScale,
        min: 0.5,
        max: 1,
        step: 0.01,
        unit: "",
        decimals: 2,
        onInput: (v) => ctx.commit((x) => (x.display.inactiveScale = v)),
      }).el,
    ),
  );
}

/** Content section: translation, romanization, track label, controls, progress bar, album art. */
export function contentSection(ctx: Ctx): HTMLElement {
  const s = ctx.get();
  const c = s.content;
  return section(
    "content",
    "Content",
    rowIf(
      ctx,
      "Translation",
      toggle(c.translation, "translation", (v) => ctx.commit((x) => (x.content.translation = v))),
      undefined,
      "Fetched from Google Translate, unofficial endpoint",
    ),
    rowIf(
      ctx,
      "Target language",
      textField(c.translationLang, (v) => ctx.commit((x) => (x.content.translationLang = v.trim() || "en")), 72, "translation language code"),
      (x) => x.content.translation,
      "BCP-47 code, for example en or ja",
    ),
    rowIf(ctx, "Romanization", toggle(c.romanization, "romanization", (v) => ctx.commit((x) => (x.content.romanization = v))), undefined, "Latin transliteration under the line"),
    rowIf(ctx, "Track label", toggle(c.trackLabel, "track label", (v) => ctx.commit((x) => (x.content.trackLabel = v)))),
    rowIf(
      ctx,
      "Playback controls",
      toggle(c.controls, "playback controls", (v) => ctx.commit((x) => (x.content.controls = v))),
      undefined,
      "Previous, play and next, shown while the pointer is over the lyrics",
    ),
    rowIf(
      ctx,
      "Progress bar",
      toggle(c.progressBar, "progress bar", (v) => ctx.commit((x) => (x.content.progressBar = v))),
      undefined,
      "Click or drag it to jump to a point in the song",
    ),
    rowIf(ctx, "Album art", toggle(c.albumArt, "album art", (v) => ctx.commit((x) => (x.content.albumArt = v))), undefined, "Shown beside the track label"),
  );
}
