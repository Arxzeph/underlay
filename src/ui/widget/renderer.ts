import { getCurrentWindow } from "@tauri-apps/api/window";
import { inTauri } from "../../ipc";
import { effectiveAlign, effectiveFontFamily } from "../../settings";
import type {
  Align,
  ControlResult,
  LyricLine,
  Lyrics,
  LyricsCore,
  Mood,
  PlayerCommand,
  ScreenSide,
  Settings,
  WidgetRenderer,
} from "../../types";
import { computeVars } from "./vars";

type Kind = "lines" | "disconnected" | "instrumental" | "fallback" | "empty";

interface LineView {
  el: HTMLDivElement;
  textEl: HTMLSpanElement;
  line: LyricLine;
  top: number;
  height: number;
  words: HTMLSpanElement[] | null;
  wordP: number[] | null;
  key: string;
}

interface LineStyle {
  cls: string;
  opacity: string;
  transform: string;
  filter: string;
}

const LOADING_GRACE_MS = 800;
/** Per-phase duration of the opacity dip used to hide a re-alignment (screen side change). */
const XF_SIDE_MS = 90;
/** Per-phase duration of the crossfade used for a mood font swap. */
const XF_FONT_MS = 160;
/** Longest a font swap waits for the new face to load before fading back in anyway. */
const FONT_WAIT_MS = 600;

/** Controls stay up this long after the pointer leaves, so moving between lines and buttons never flickers. */
const OVER_LINGER_MS = 700;
const NOTE_MS = 3200;

/** What to tell the user when a playback command fails; null when it worked. */
export function controlFailureText(r: ControlResult): string | null {
  switch (r) {
    case "ok":
      return null;
    case "reconnect":
      return "Reconnect Spotify in Underlay settings to use playback controls";
    case "premium":
      return "Playback controls need Spotify Premium";
    case "no-device":
      return "Nothing is playing on Spotify";
    case "error":
      return "Spotify did not respond, try again";
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";
/** 24-unit line icons (1.5 px stroke at 18 px), drawn in currentColor. */
const ICONS = {
  previous: '<path d="M18 19 8.5 12 18 5Z"/><path d="M6 5v14"/>',
  next: '<path d="M6 5l9.5 7L6 19Z"/><path d="M18 5v14"/>',
  play: '<path d="M7 4.5 19 12 7 19.5Z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
} as const;

function icon(name: keyof typeof ICONS): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = ICONS[name];
  return svg;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  return node;
}

/** Fills a text holder: plain text, a dots pause indicator for long gaps, or a spacer. */
function fillPlain(holder: HTMLElement, line: LyricLine): void {
  if (line.text !== "") {
    holder.textContent = line.text;
    return;
  }
  if (line.endMs - line.startMs > 3000) {
    const dots = el("span", "lw-dots");
    for (let i = 0; i < 3; i++) dots.append(el("i"));
    holder.replaceChildren(dots);
  } else {
    holder.textContent = " ";
  }
}

function subLine(text: string): HTMLDivElement {
  const node = el("div", "lw-sub");
  // Each line resolves its own base direction (Urdu, Arabic, Hebrew...); alignment stays explicit in CSS.
  node.dir = "auto";
  node.textContent = text;
  return node;
}

/** CSS font shorthand used to preload a family before swapping to it. */
function fontSpec(s: Settings, family: string): string {
  return `${s.font.italic ? "italic " : ""}${s.font.weight} ${s.font.sizePx}px "${family.replace(/["\\]/g, "")}"`;
}

function needsSpace(prev: string, next: string): boolean {
  return !/\s$/.test(prev) && !/^\s/.test(next);
}

/** Creates the widget renderer. One rAF loop; DOM is touched only on state changes. */
export function createRenderer(
  root: HTMLElement,
  core: LyricsCore,
  settings: Settings,
  opts: { preview: boolean },
): WidgetRenderer {
  const preview = opts.preview;
  let s = settings;
  let curCore = core;
  let snap = core.getSnapshot();
  let unsubs: Array<() => void> = [];
  let lyricsRef: Lyrics | null | undefined = undefined;
  let lines: LineView[] = [];
  let lastKind: Kind | "" = "";
  let lastActive = -2;
  let needApply = true;
  let snapTrack = true;
  let trackY = 0;
  let writtenY = Number.NaN;
  let lastDim = false;
  let lastNow = 0;
  let lastRefresh = 0;
  let loadingSince = 0;
  let lastProgress = -1;
  let lastMetaKey = "";
  let editMode = false;
  let destroyed = false;
  let raf = 0;
  // Rendered vs. latest-reported screen side and mood. They differ only while a crossfade is fading
  // out, so a settings tick mid-fade cannot swap the composition before the stage is invisible.
  let side: ScreenSide | null = null;
  let wantSide: ScreenSide | null = null;
  let mood: Mood = snap.mood;
  let wantMood: Mood = snap.mood;
  // Crossfade state: "out" = fading to 0 (swaps queued), "in" = fading back.
  let xfPhase: "idle" | "out" | "in" = "idle";
  let xfSwaps: Array<() => void> = [];
  let xfWaits: Array<Promise<unknown>> = [];
  let xfTimer: ReturnType<typeof setTimeout> | undefined;

  /* ---------------- DOM ---------------- */
  const wrap = el("div", "lw-root");
  const stage = el("div", "lw-stage");
  const track = el("div", "lw-track");
  const stateBox = el("div", "lw-state-box");
  const stateTitle = el("div", "lw-state");
  stateTitle.dir = "auto";
  const stateSub = el("div", "lw-state-sub");
  stateBox.append(stateTitle, stateSub);
  stage.append(track, stateBox);

  const meta = el("div", "lw-meta");
  const art = el("img", "lw-art");
  art.alt = "";
  const metaText = el("div", "lw-meta-text");
  metaText.dir = "auto";
  // DOM order is art, text; right alignment mirrors it in CSS (row-reverse) so the art hugs the edge.
  meta.append(art, metaText);

  const ctl = el("div", "lw-ctl");
  // Transport controls read left-to-right in every script.
  ctl.dir = "ltr";
  const ctlButton = (label: string, name: keyof typeof ICONS, cmd: PlayerCommand) => {
    const b = el("button", "lw-btn");
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.title = label;
    b.append(icon(name));
    b.addEventListener("click", () => send(cmd));
    return b;
  };
  const prevBtn = ctlButton("Previous", "previous", { kind: "previous" });
  const playBtn = ctlButton("Pause", "pause", { kind: "toggle" });
  const nextBtn = ctlButton("Next", "next", { kind: "next" });
  ctl.append(prevBtn, playBtn, nextBtn);
  let shownPlaying: boolean | null = null;

  const note = el("div", "lw-note");
  note.dir = "auto";
  let noteTimer: ReturnType<typeof setTimeout> | undefined;

  const bar = el("div", "lw-bar");
  const barLine = el("div", "lw-bar-line");
  const barFill = el("div", "lw-bar-fill");
  barLine.append(barFill);
  bar.append(barLine);
  /** 0..1 while the progress bar is being dragged; the bar shows it instead of playback. */
  let scrub: number | null = null;

  // Pointer over the content: natively (webview gets the mouse) or reported by Rust while click-through.
  let overNative = false;
  let overHook = false;
  let overShown = false;
  let overTimer: ReturnType<typeof setTimeout> | undefined;

  const edit = el("div", "lw-edit");
  const hint = el("div", "lw-edit-hint");
  hint.textContent = "Drag to move · Right-click to lock";
  const grip = el("div", "lw-grip");
  edit.append(hint, grip);

  wrap.append(stage, meta, ctl, note, bar, edit);
  root.append(wrap);

  /* ---------------- settings -> CSS ---------------- */
  function applySettingsVars(): void {
    const align: Align = effectiveAlign(s, side);
    const vars = computeVars(s, snap.accent, { align, family: effectiveFontFamily(s, mood) });
    for (const k of Object.keys(vars)) wrap.style.setProperty(k, vars[k]!);
    wrap.dataset.mode = s.display.mode;
    wrap.dataset.align = align;
    meta.dataset.align = align;
    stateBox.style.textAlign = align;
    bar.dataset.align = align;
    ctl.dataset.align = align;
    note.style.textAlign = align;
    refreshControls();
    if (s.display.mode === "single") track.style.transform = "";
    snapTrack = true;
    lastMetaKey = "";
    needApply = true;
  }

  /* ---------------- playback controls + seek ---------------- */
  function send(cmd: PlayerCommand): void {
    void curCore.control(cmd).then((r) => {
      const text = controlFailureText(r);
      if (text) showNote(text);
    });
  }

  function showNote(text: string): void {
    note.textContent = text;
    note.classList.add("lw-on");
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => note.classList.remove("lw-on"), NOTE_MS);
  }

  /** While click-through the webview only sees the mouse over the controls, so Rust reports hover. */
  function passthrough(): boolean {
    return !preview && s.window.locked && s.window.clickThrough;
  }

  function updateOver(): void {
    const over = passthrough() ? overHook || overNative : overNative;
    clearTimeout(overTimer);
    if (over) {
      if (!overShown) {
        overShown = true;
        wrap.classList.add("lw-over");
      }
    } else if (overShown) {
      overTimer = setTimeout(() => {
        overShown = false;
        wrap.classList.remove("lw-over");
      }, OVER_LINGER_MS);
    }
  }

  /** Shows/hides the control row and progress bar and keeps the play/pause icon current. */
  function refreshControls(): void {
    const hasTrack = snap.playback.track !== null && lastKind !== "disconnected";
    ctl.style.display = s.content.controls && hasTrack ? "" : "none";
    bar.style.display = s.content.progressBar ? "" : "none";
    bar.classList.toggle("lw-seekable", hasTrack);
    const playing = snap.playback.isPlaying;
    if (playing !== shownPlaying) {
      shownPlaying = playing;
      playBtn.replaceChildren(icon(playing ? "pause" : "play"));
      const label = playing ? "Pause" : "Play";
      playBtn.setAttribute("aria-label", label);
      playBtn.title = label;
    }
  }

  function barFraction(clientX: number): number {
    const r = barLine.getBoundingClientRect();
    if (r.width <= 0) return 0;
    const f = bar.dataset.align === "right" ? (r.right - clientX) / r.width : (clientX - r.left) / r.width;
    return Math.min(1, Math.max(0, f));
  }

  bar.addEventListener("pointerdown", (e: PointerEvent) => {
    if (e.button !== 0 || !snap.playback.track) return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    scrub = barFraction(e.clientX);
    bar.classList.add("lw-scrub");
  });
  bar.addEventListener("pointermove", (e: PointerEvent) => {
    if (scrub !== null) scrub = barFraction(e.clientX);
  });
  const endScrub = (commit: boolean) => {
    if (scrub === null) return;
    const f = scrub;
    scrub = null;
    bar.classList.remove("lw-scrub");
    const t = snap.playback.track;
    if (commit && t && t.durationMs > 0) send({ kind: "seek", positionMs: f * t.durationMs });
  };
  bar.addEventListener("pointerup", () => endScrub(true));
  bar.addEventListener("pointercancel", () => endScrub(false));
  // The edit-mode handler below must not turn a press on the controls into a window drag.
  ctl.addEventListener("mousedown", (e) => e.stopPropagation());
  bar.addEventListener("mousedown", (e) => e.stopPropagation());

  const hoverTarget = preview ? wrap : document.documentElement;
  hoverTarget.addEventListener("mouseenter", () => {
    overNative = true;
    updateOver();
  });
  hoverTarget.addEventListener("mouseleave", () => {
    overNative = false;
    updateOver();
  });

  /* ---------------- crossfade (side / mood font swaps) ---------------- */
  /** Whether a swap is worth hiding: something is on screen and motion is on. */
  function fadeWorthwhile(): boolean {
    return s.animation.enabled && !wrap.classList.contains("lw-hidden") && lastKind !== "" && lastKind !== "empty";
  }

  /**
   * Fades stage + meta + bar to 0 over `ms`, runs `swap` (after `ready` settles, capped), then fades back.
   * Requests arriving while fading out join the same dip; later ones start a new dip from wherever the
   * fade-in got to. Runs `swap` immediately when nothing visible would change.
   */
  function crossfade(ms: number, swap: () => void, ready?: Promise<unknown>): void {
    if (!fadeWorthwhile()) {
      swap();
      return;
    }
    xfSwaps.push(swap);
    if (ready) xfWaits.push(ready);
    if (xfPhase === "out") return;
    xfPhase = "out";
    clearTimeout(xfTimer);
    wrap.style.setProperty("--lw-xf", `${ms}ms`);
    wrap.classList.add("lw-xf", "lw-xf-out");
    xfTimer = setTimeout(() => void dip(ms), ms);
  }

  async function dip(ms: number): Promise<void> {
    const waits = xfWaits;
    xfWaits = [];
    if (waits.length > 0) {
      await Promise.race([Promise.allSettled(waits), new Promise((r) => setTimeout(r, FONT_WAIT_MS))]);
    }
    if (destroyed) return;
    const swaps = xfSwaps;
    xfSwaps = [];
    for (const f of swaps) f();
    xfPhase = "in";
    wrap.classList.remove("lw-xf-out");
    xfTimer = setTimeout(() => {
      xfPhase = "idle";
      wrap.classList.remove("lw-xf");
    }, ms);
  }

  /** Brings the rendered side in line with the reported one (dip when the alignment actually changes). */
  function syncSide(): void {
    if (wantSide === side) return;
    const first = side === null;
    const changes = effectiveAlign(s, wantSide) !== effectiveAlign(s, side);
    const swap = () => {
      side = wantSide;
      applySettingsVars();
    };
    if (!changes) side = wantSide;
    else if (first) swap();
    else crossfade(XF_SIDE_MS, swap);
  }

  /** Brings the rendered mood in line with the core's (crossfade when the font family changes). */
  function syncMood(): void {
    if (wantMood === mood) return;
    const nextFamily = effectiveFontFamily(s, wantMood);
    if (nextFamily === effectiveFontFamily(s, mood)) {
      mood = wantMood;
      return;
    }
    // The family change re-wraps lines; applySettingsVars sets needApply so offsets are re-measured.
    const ready = document.fonts.load(fontSpec(s, nextFamily)).catch(() => null);
    crossfade(
      XF_FONT_MS,
      () => {
        mood = wantMood;
        applySettingsVars();
      },
      ready,
    );
  }

  /* ---------------- lines ---------------- */
  function makeLine(line: LyricLine): LineView {
    const node = el("div", "lw-line");
    const textEl = el("span", "lw-text");
    // Base direction per line, so RTL lyrics shape and order correctly whatever the alignment.
    textEl.dir = "auto";
    fillPlain(textEl, line);
    node.append(textEl);
    if (s.content.translation && line.translation) node.append(subLine(line.translation));
    if (s.content.romanization && line.romanization) node.append(subLine(line.romanization));
    return { el: node, textEl, line, top: 0, height: 0, words: null, wordP: null, key: "" };
  }

  function rebuild(lyrics: Lyrics | null): void {
    track.replaceChildren();
    lines = [];
    if (lyrics && !lyrics.instrumental) {
      for (let i = 0; i < lyrics.lines.length; i++) {
        const v = makeLine(lyrics.lines[i]!);
        lines.push(v);
      }
      track.append(...lines.map((v) => v.el));
    }
    needApply = true;
    snapTrack = true;
  }

  function buildWords(v: LineView): void {
    const words = v.line.words;
    const out: HTMLSpanElement[] = [];
    v.textEl.replaceChildren();
    let prev = "";
    words.forEach((w, i) => {
      if (i > 0 && needsSpace(prev, w.text)) v.textEl.append(" ");
      const sp = el("span", "lw-word lw-fill");
      sp.textContent = w.text;
      sp.style.animationDelay = `${i * 35}ms`;
      v.textEl.append(sp);
      out.push(sp);
      prev = w.text;
    });
    v.words = out;
    v.wordP = out.map(() => -1);
  }

  function unbuildWords(v: LineView): void {
    v.words = null;
    v.wordP = null;
    fillPlain(v.textEl, v.line);
  }

  function updateWords(v: LineView, pos: number): void {
    const ws = v.line.words;
    const els = v.words;
    const ps = v.wordP;
    if (!els || !ps) return;
    for (let i = 0; i < els.length; i++) {
      const w = ws[i];
      if (!w) continue;
      const span = w.endMs - w.startMs;
      let p = span <= 0 ? (pos >= w.startMs ? 1 : 0) : (pos - w.startMs) / span;
      p = p < 0 ? 0 : p > 1 ? 1 : p;
      const q = Math.round(p * 100) / 100;
      if (q !== ps[i]) {
        ps[i] = q;
        els[i]!.style.setProperty("--p", String(q));
      }
    }
  }

  /** Inline style + color class for line at distance d from the active index. */
  function styleFor(d: number): LineStyle {
    const mode = s.display.mode;
    const blur = s.animation.inactiveBlurPx;
    const iscale = `scale(${s.display.inactiveScale})`;
    if (d === 0) return { cls: "active", opacity: "1", transform: mode === "single" ? "translateY(-50%)" : "none", filter: "none" };
    if (mode === "single") {
      const dir = d > 0 ? "0.5em" : "-0.5em";
      let transform = `translateY(calc(-50% + ${dir}))`;
      let filter = "none";
      const t = s.animation.transition;
      if (t === "scale") transform = `translateY(-50%) scale(0.92)`;
      if (t === "blur") filter = "blur(8px)";
      if (t === "fade" || t === "none") transform = "translateY(-50%)";
      return { cls: "inactive", opacity: "0", transform, filter };
    }
    if (mode === "focus") {
      if (d === -1) return { cls: "inactive", opacity: "var(--lw-inactive-opacity)", transform: iscale, filter: `blur(${blur}px)` };
      if (d === 1) return { cls: "next", opacity: "var(--lw-inactive-opacity)", transform: iscale, filter: `blur(${blur}px)` };
      return { cls: "inactive", opacity: "0", transform: iscale, filter: "none" };
    }
    if (mode === "kinetic") {
      if (d === 1) return { cls: "next", opacity: "var(--lw-inactive-opacity)", transform: iscale, filter: "none" };
      return { cls: "inactive", opacity: "0", transform: iscale, filter: "none" };
    }
    // scroll: window of visibleLines centered on the active line, falloff with distance.
    const ad = Math.abs(d);
    const half = Math.floor(s.display.visibleLines / 2);
    if (ad > half) return { cls: d > 0 ? "next" : "inactive", opacity: "0", transform: iscale, filter: "none" };
    const op = s.colors.inactiveOpacity * Math.max(0, 1 - (ad - 1) * 0.3);
    return {
      cls: d === 1 ? "next" : "inactive",
      opacity: op.toFixed(3),
      transform: iscale,
      filter: `blur(${(blur * Math.min(ad, 3)).toFixed(2)}px)`,
    };
  }

  function applyActive(c: number, synced: boolean): void {
    const kinetic = s.display.mode === "kinetic";
    for (let i = 0; i < lines.length; i++) {
      const v = lines[i]!;
      const d = i - c;
      const st = styleFor(d);
      const wantWords = kinetic && synced && d === 0 && v.line.words.length > 0;
      if (wantWords && !v.words) buildWords(v);
      else if (!wantWords && v.words) unbuildWords(v);
      const key = `${st.cls}|${st.opacity}|${st.transform}|${st.filter}`;
      if (key === v.key) continue;
      v.key = key;
      v.el.className = `lw-line lw-${st.cls}`;
      v.el.style.opacity = st.opacity;
      v.el.style.transform = st.transform;
      v.el.style.filter = st.filter;
    }
  }

  function measure(): void {
    for (const v of lines) {
      v.top = v.el.offsetTop;
      v.height = v.el.offsetHeight;
    }
  }

  /* ---------------- kind (what the stage shows) ---------------- */
  function kindNow(now: number): Kind {
    const ls = snap.lyrics;
    if (!preview && (snap.auth.status === "logged-out" || snap.auth.status === "error")) return "disconnected";
    if (ls.status === "loading") {
      if (lines.length > 0 && now - loadingSince < LOADING_GRACE_MS) return "lines";
      return "empty";
    }
    if (ls.lyrics) {
      if (ls.lyrics.instrumental) return "instrumental";
      if (lines.length > 0) return "lines";
      return "empty";
    }
    if ((ls.status === "not-found" || ls.status === "error") && s.behavior.fallbackText.trim() !== "") return "fallback";
    return "empty";
  }

  function applyKind(kind: Kind): void {
    lastKind = kind;
    track.style.display = kind === "lines" ? "" : "none";
    const showState = kind === "disconnected" || kind === "instrumental" || kind === "fallback";
    stateBox.style.display = showState ? "" : "none";
    stateTitle.className = kind === "fallback" ? "lw-state lw-state-active" : "lw-state";
    if (kind === "disconnected") {
      stateTitle.textContent = "Spotify not connected";
      stateSub.textContent = "Open Underlay settings from the tray to connect";
      stateSub.style.display = "";
    } else {
      stateSub.textContent = "";
      stateSub.style.display = "none";
      stateTitle.textContent = kind === "instrumental" ? "Instrumental" : kind === "fallback" ? s.behavior.fallbackText : "";
    }
    lastActive = -2;
    needApply = true;
    refreshControls();
  }

  /* ---------------- meta (track label, art) ---------------- */
  function refreshMeta(): void {
    const t = snap.playback.track;
    const showText = s.content.trackLabel && t !== null;
    const artUrl = s.content.albumArt && t?.albumArtUrl ? t.albumArtUrl : null;
    const ly = snap.lyrics.lyrics;
    // Estimated timing should not be mistaken for real sync.
    const unsynced = ly !== null && !ly.synced && !ly.instrumental;
    const key = `${t?.id ?? ""}|${showText}|${artUrl ?? ""}|${unsynced}`;
    if (key === lastMetaKey) return;
    lastMetaKey = key;
    metaText.textContent = t
      ? `${t.title}${t.artists.length ? ` — ${t.artists.join(", ")}` : ""}${unsynced ? " · lyrics not synced" : ""}`
      : "";
    metaText.style.display = showText ? "" : "none";
    if (artUrl) {
      if (art.src !== artUrl) art.src = artUrl;
      art.style.display = "";
    } else {
      art.style.display = "none";
    }
    meta.style.display = showText || artUrl ? "" : "none";
  }

  /* ---------------- core data refresh (events + low-rate fallback) ---------------- */
  function refresh(): void {
    const prevAccent = snap.accent;
    const prevStatus = snap.lyrics.status;
    snap = curCore.getSnapshot();
    lastRefresh = performance.now();
    if (snap.lyrics.lyrics !== lyricsRef) {
      lyricsRef = snap.lyrics.lyrics;
      rebuild(lyricsRef);
    }
    if (snap.accent !== prevAccent) applySettingsVars();
    if (snap.mood !== wantMood) {
      wantMood = snap.mood;
      syncMood();
    }
    if (snap.lyrics.status === "loading" && prevStatus !== "loading") loadingSince = performance.now();
    if (snap.lyrics.status !== "loading") loadingSince = 0;
    refreshMeta();
    refreshControls();
  }

  function subscribe(c: LyricsCore): void {
    unsubs.forEach((u) => u());
    unsubs = [
      c.on("auth", refresh),
      c.on("playback", refresh),
      c.on("track", refresh),
      c.on("lyrics", refresh),
      c.on("accent", refresh),
      c.on("mood", refresh),
    ];
  }

  /* ---------------- frame loop ---------------- */
  function frame(now: number): void {
    if (destroyed) return;
    raf = requestAnimationFrame(frame);
    const dt = lastNow ? Math.min(100, now - lastNow) : 16;
    lastNow = now;
    if (now - lastRefresh > 500) refresh();

    const perf = performance.now();
    const kind = kindNow(perf);
    if (kind !== lastKind) applyKind(kind);
    const dim = snap.lyrics.status === "loading";
    if (dim !== lastDim) {
      lastDim = dim;
      wrap.classList.toggle("lw-dim", dim);
    }
    const f = curCore.getFrame(perf);

    if (kind === "lines") {
      // Unsynced lyrics advance on estimated timings: same layout, but no word-by-word highlight.
      const synced = snap.lyrics.lyrics?.synced === true;
      const c = f.activeIndex;
      const changed = c !== lastActive;
      if (changed || needApply) {
        if (c >= lines.length) lastActive = -2;
        applyActive(c, synced);
        measure();
        lastActive = c;
        needApply = false;
      }
      if (synced && c >= 0 && c < lines.length) {
        const v = lines[c]!;
        if (v.words) updateWords(v, f.positionMs);
      }
      if (s.display.mode !== "single") {
        // Before the first line, center line 0 (shown dimmed as "next").
        const ci = Math.min(Math.max(c, 0), lines.length - 1);
        const anchor = lines[ci];
        const target = anchor ? stage.clientHeight / 2 - (anchor.top + anchor.height / 2) : 0;
        if (snapTrack || !s.animation.enabled) {
          trackY = target;
          snapTrack = false;
        } else {
          const tau = Math.max(60, s.animation.durationMs / 3);
          trackY += (target - trackY) * (1 - Math.exp(-dt / tau));
        }
        if (!(Math.abs(trackY - writtenY) <= 0.05)) {
          writtenY = trackY;
          track.style.transform = `translate3d(0, ${trackY.toFixed(2)}px, 0)`;
        }
      }
    }

    if (s.content.progressBar && snap.playback.track) {
      const pr = scrub ?? f.trackProgress;
      if (Math.abs(pr - lastProgress) > 0.0005) {
        lastProgress = pr;
        barFill.style.transform = `scaleX(${pr.toFixed(4)})`;
      }
    }
  }

  /* ---------------- edit mode (drag / resize) ---------------- */
  wrap.addEventListener("mousedown", (e: MouseEvent) => {
    if (!editMode || preview || !inTauri || e.button !== 0) return;
    const win = getCurrentWindow();
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest(".lw-grip")) void win.startResizeDragging("SouthEast");
    else void win.startDragging();
  });

  /* ---------------- bootstrap ---------------- */
  // Line wrapping (and therefore cached offsets) changes with stage width and font loading.
  const ro = new ResizeObserver(() => {
    needApply = true;
  });
  ro.observe(stage);
  void document.fonts.ready.then(() => {
    needApply = true;
  });
  // Mood fonts may finish loading after the swap (wait cap hit); re-measure when any face lands.
  const onFontsLoaded = () => {
    needApply = true;
  };
  document.fonts.addEventListener("loadingdone", onFontsLoaded);
  subscribe(curCore);
  applySettingsVars();
  refresh();
  raf = requestAnimationFrame(frame);

  return {
    setSettings(next: Settings): void {
      const subKey = (x: Settings) => `${x.content.translation}|${x.content.romanization}`;
      const subsChanged = subKey(next) !== subKey(s);
      s = next;
      applySettingsVars();
      if (subsChanged) rebuild(lyricsRef ?? null);
      refreshMeta();
      edit.classList.toggle("lw-on", editMode && !preview);
    },
    setCore(next: LyricsCore): void {
      curCore = next;
      subscribe(next);
      lyricsRef = undefined;
      loadingSince = 0;
      snap = next.getSnapshot();
      refresh();
    },
    setHidden(hidden: boolean): void {
      wrap.classList.toggle("lw-hidden", hidden);
    },
    setScreenSide(next: ScreenSide): void {
      wantSide = next;
      syncSide();
    },
    setPointerOver(over: boolean): void {
      overHook = over;
      updateOver();
    },
    notify(text: string): void {
      showNote(text);
    },
    setEditMode(on: boolean): void {
      editMode = on;
      edit.classList.toggle("lw-on", on && !preview);
    },
    destroy(): void {
      destroyed = true;
      cancelAnimationFrame(raf);
      clearTimeout(xfTimer);
      clearTimeout(overTimer);
      clearTimeout(noteTimer);
      document.fonts.removeEventListener("loadingdone", onFontsLoaded);
      ro.disconnect();
      unsubs.forEach((u) => u());
      unsubs = [];
      wrap.remove();
    },
  };
}
