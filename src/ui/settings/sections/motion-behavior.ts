import { button, dropdown, row, segmented, slider, textField, toggle } from "../controls";
import type { SliderHandle } from "../controls";
import type { Ctx } from "../context";
import { section, subhead } from "../context";
import { clamp, h } from "../dom";
import { call } from "../../../ipc";
import type { Easing, Settings, TransitionType } from "../../../types";

/** Row helper that registers a dimming rule. */
function rowIf(ctx: Ctx, label: string, control: HTMLElement, when?: (s: Settings) => boolean, hint?: string): HTMLElement {
  const r = row(label, control, hint);
  if (when) ctx.enableWhen(r, () => when(ctx.get()));
  return r;
}

const EASINGS: { value: Easing; label: string }[] = [
  { value: "linear", label: "Linear" },
  { value: "ease", label: "Ease" },
  { value: "ease-out", label: "Ease out" },
  { value: "ease-in-out", label: "Ease in out" },
  { value: "spring", label: "Spring" },
];

/** Motion section: transitions between lines. Everything except the master switch dims when disabled. */
export function motionSection(ctx: Ctx): HTMLElement {
  const a = ctx.get().animation;
  const live = (x: Settings) => x.animation.enabled;
  return section(
    "motion",
    "Motion",
    rowIf(ctx, "Animation", toggle(a.enabled, "animation", (v) => ctx.commit((x) => (x.animation.enabled = v))), undefined, "Off makes every change instant"),
    rowIf(
      ctx,
      "Transition",
      segmented<TransitionType>(
        a.transition,
        [
          { value: "none", label: "None" },
          { value: "fade", label: "Fade" },
          { value: "slide", label: "Slide" },
          { value: "scale", label: "Scale" },
          { value: "blur", label: "Blur" },
        ],
        (v) => ctx.commit((x) => (x.animation.transition = v)),
        "transition type",
      ),
      live,
      "Single mode only",
    ),
    rowIf(
      ctx,
      "Duration",
      slider({ value: a.durationMs, min: 0, max: 1500, step: 10, unit: "ms", onInput: (v) => ctx.commit((x) => (x.animation.durationMs = v)) }).el,
      live,
    ),
    rowIf(ctx, "Easing", dropdown(a.easing, EASINGS, (v) => ctx.commit((x) => (x.animation.easing = v)), "easing"), live),
    rowIf(
      ctx,
      "Inactive blur",
      slider({
        value: a.inactiveBlurPx,
        min: 0,
        max: 8,
        step: 0.1,
        unit: "px",
        decimals: 1,
        onInput: (v) => ctx.commit((x) => (x.animation.inactiveBlurPx = v)),
      }).el,
      live,
    ),
  );
}

const AUTOSTART_HINT = "Opens Underlay quietly when you sign in";

/** "Start with Windows" row: reads the real OS state, writes through autostart_set, reverts on failure. */
function startWithWindowsRow(): HTMLElement {
  const sw = toggle(false, "start with Windows", (v) => {
    hint.textContent = AUTOSTART_HINT;
    call("autostart_set", { enabled: v }).then(
      (actual) => sw.setAttribute("aria-checked", String(actual)),
      (e: unknown) => {
        sw.setAttribute("aria-checked", String(!v));
        hint.textContent = `Could not change: ${String(e)}`;
      },
    );
  });
  const r = row("Start with Windows", sw, AUTOSTART_HINT);
  const hint = r.querySelector<HTMLElement>(".row-hint") ?? h("span", "row-hint");
  call("autostart_get", {}).then(
    (on) => sw.setAttribute("aria-checked", String(on)),
    () => undefined,
  );
  return r;
}

/** Behavior section: visibility rules, lyric offset, fallback text, window flags. */
export function behaviorSection(ctx: Ctx): HTMLElement {
  const s = ctx.get();
  const b = s.behavior;
  const offset: SliderHandle = slider({
    value: b.offsetMs,
    min: -3000,
    max: 3000,
    step: 50,
    unit: "ms",
    onInput: (v) => ctx.commit((x) => (x.behavior.offsetMs = v)),
  });
  const nudge = (delta: number) => {
    const next = clamp(ctx.get().behavior.offsetMs + delta, -3000, 3000);
    ctx.commit((x) => (x.behavior.offsetMs = next));
    offset.set(next);
  };
  const offsetControl = h(
    "div",
    "offset-control",
    offset.el,
    h(
      "div",
      "offset-buttons",
      button("−100", "secondary", () => nudge(-100)),
      button("+100", "secondary", () => nudge(100)),
      button("Reset", "secondary", () => nudge(-ctx.get().behavior.offsetMs)),
    ),
  );
  const autostartRow = startWithWindowsRow();
  return section(
    "behavior",
    "Behavior",
    autostartRow,
    rowIf(ctx, "Hide when nothing plays", toggle(b.hideWhenIdle, "hide when idle", (v) => ctx.commit((x) => (x.behavior.hideWhenIdle = v)))),
    rowIf(ctx, "Hide over fullscreen apps", toggle(b.hideOnFullscreen, "hide on fullscreen", (v) => ctx.commit((x) => (x.behavior.hideOnFullscreen = v)))),
    rowIf(ctx, "Lyric offset", offsetControl, undefined, "Positive shows lyrics earlier"),
    rowIf(
      ctx,
      "Fallback text",
      textField(b.fallbackText, (v) => ctx.commit((x) => (x.behavior.fallbackText = v)), 240, "fallback text"),
      undefined,
      "Shown when lyrics are not found. Empty shows only the track",
    ),
    subhead("Window"),
    rowIf(ctx, "Lock position", toggle(s.window.locked, "lock position", (v) => ctx.commit((x) => (x.window.locked = v)))),
    rowIf(
      ctx,
      "Click-through",
      toggle(s.window.clickThrough, "click-through", (v) => ctx.commit((x) => (x.window.clickThrough = v))),
      undefined,
      "Mouse passes through to the desktop while the widget is locked",
    ),
  );
}
