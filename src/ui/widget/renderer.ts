import { getCurrentWindow } from "@tauri-apps/api/window";
import { inTauri } from "../../ipc";
import type { LyricLine, Lyrics, LyricsCore, Settings, WidgetRenderer } from "../../types";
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
  node.textContent = text;
  return node;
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

  /* ---------------- DOM ---------------- */
  const wrap = el("div", "lw-root");
  const stage = el("div", "lw-stage");
  const track = el("div", "lw-track");
  const stateBox = el("div", "lw-state-box");
  const stateTitle = el("div", "lw-state");
  const stateSub = el("div", "lw-state-sub");
  stateBox.append(stateTitle, stateSub);
  stage.append(track, stateBox);

  const meta = el("div", "lw-meta");
  const art = el("img", "lw-art");
  art.alt = "";
  const metaText = el("div", "lw-meta-text");
  meta.append(art, metaText);

  const bar = el("div", "lw-bar");
  const barFill = el("div", "lw-bar-fill");
  bar.append(barFill);

  const edit = el("div", "lw-edit");
  const hint = el("div", "lw-edit-hint");
  hint.textContent = "Drag to move · Lock from the tray";
  const grip = el("div", "lw-grip");
  edit.append(hint, grip);

  wrap.append(stage, meta, bar, edit);
  root.append(wrap);

  /* ---------------- settings -> CSS ---------------- */
  function applySettingsVars(): void {
    const vars = computeVars(s, snap.accent);
    for (const k of Object.keys(vars)) wrap.style.setProperty(k, vars[k]!);
    wrap.dataset.mode = s.display.mode;
    wrap.dataset.align = s.display.align;
    meta.dataset.align = s.display.align;
    stateBox.style.textAlign = s.display.align;
    bar.style.display = s.content.progressBar ? "" : "none";
    if (s.display.mode === "single") track.style.transform = "";
    snapTrack = true;
    lastMetaKey = "";
    needApply = true;
  }

  /* ---------------- lines ---------------- */
  function makeLine(line: LyricLine): LineView {
    const node = el("div", "lw-line");
    const textEl = el("span", "lw-text");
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
      const max = lyrics.synced ? lyrics.lines.length : Math.min(lyrics.lines.length, 6);
      for (let i = 0; i < max; i++) {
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
  function styleFor(d: number, synced: boolean): LineStyle {
    const mode = s.display.mode;
    const blur = s.animation.inactiveBlurPx;
    const iscale = `scale(${s.display.inactiveScale})`;
    if (!synced) return { cls: "static", opacity: "1", transform: "none", filter: "none" };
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
      const d = synced ? i - c : 0;
      const st = styleFor(d, synced);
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
      stateSub.textContent = "Open Lyric settings from the tray to connect";
      stateSub.style.display = "";
    } else {
      stateSub.textContent = "";
      stateSub.style.display = "none";
      stateTitle.textContent = kind === "instrumental" ? "Instrumental" : kind === "fallback" ? s.behavior.fallbackText : "";
    }
    lastActive = -2;
    needApply = true;
  }

  /* ---------------- meta (track label, art) ---------------- */
  function refreshMeta(): void {
    const t = snap.playback.track;
    const showText = s.content.trackLabel && t !== null;
    const artUrl = s.content.albumArt && t?.albumArtUrl ? t.albumArtUrl : null;
    const key = `${t?.id ?? ""}|${showText}|${artUrl ?? ""}`;
    if (key === lastMetaKey) return;
    lastMetaKey = key;
    metaText.textContent = t ? `${t.title}${t.artists.length ? ` — ${t.artists.join(", ")}` : ""}` : "";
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
    if (snap.lyrics.status === "loading" && prevStatus !== "loading") loadingSince = performance.now();
    if (snap.lyrics.status !== "loading") loadingSince = 0;
    refreshMeta();
  }

  function subscribe(c: LyricsCore): void {
    unsubs.forEach((u) => u());
    unsubs = [c.on("auth", refresh), c.on("playback", refresh), c.on("track", refresh), c.on("lyrics", refresh), c.on("accent", refresh)];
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
      const synced = snap.lyrics.lyrics?.synced === true;
      const c = synced ? f.activeIndex : -1;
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
        const ci = synced ? Math.min(Math.max(c, 0), lines.length - 1) : 0;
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
      const pr = f.trackProgress;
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
    setScreenSide(): void {
      // Implemented by the screen-side work.
    },
    setEditMode(on: boolean): void {
      editMode = on;
      edit.classList.toggle("lw-on", on && !preview);
    },
    destroy(): void {
      destroyed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      unsubs.forEach((u) => u());
      unsubs = [];
      wrap.remove();
    },
  };
}
