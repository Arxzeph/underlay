import { createDemoCore, createMirrorCore } from "../../core";
import { inTauri, onEvent } from "../../ipc";
import { loadSettings, parseSettings, saveSettings } from "../../settings";
import type { LyricsCore, ScreenSide, Settings } from "../../types";
import { classifySide, trackScreenSide } from "../widget/placement";
import { createRenderer } from "../widget/renderer";
import { accountSection, presetsSection } from "./sections/account-presets";
import { behaviorSection, motionSection } from "./sections/motion-behavior";
import { contentSection, layoutSection } from "./sections/layout-content";
import { colorSection, textSection } from "./sections/text-color";
import type { Ctx } from "./context";
import { h } from "./dom";
import { mountWallpaper } from "./wallpaper";

/** LRC-style timecode: [mm:ss.cc]. */
function timecode(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 10));
  const cs = t % 100;
  const sec = Math.floor(t / 100) % 60;
  const min = Math.floor(t / 6000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `[${p(min)}:${p(sec)}.${p(cs)}]`;
}

interface SectionDef {
  id: string;
  label: string;
  build: (ctx: Ctx) => HTMLElement;
}

const SECTIONS: SectionDef[] = [
  { id: "account", label: "Account", build: accountSection },
  { id: "text", label: "Text", build: textSection },
  { id: "color", label: "Color", build: colorSection },
  { id: "layout", label: "Layout", build: layoutSection },
  { id: "content", label: "Content", build: contentSection },
  { id: "motion", label: "Motion", build: motionSection },
  { id: "behavior", label: "Behavior", build: behaviorSection },
  { id: "presets", label: "Presets", build: presetsSection },
];

interface Rule {
  row: HTMLElement;
  when: () => boolean;
}

/** Mounts the whole settings window: nav, live preview, controls. */
export async function mountSettings(root: HTMLElement): Promise<void> {
  let s: Settings = devOverrides(await loadSettings());
  const mirror = createMirrorCore();
  const demo = createDemoCore();
  mirror.start();

  /* ---------- shell ---------- */
  const nav = h("nav", "nav", h("div", "wordmark", "Underlay"));
  const navButtons = SECTIONS.map((def) => {
    const b = h("button", "nav-item", def.label);
    b.type = "button";
    b.dataset.target = def.id;
    b.addEventListener("click", () => scrollTo(def.id));
    return b;
  });
  nav.append(...navButtons);

  const backdrop = h("div", "backdrop", null);
  const stageHost = h("div", "preview-stage", null);
  const captionLabel = h("span", "preview-label", "Sample");
  const captionTime = h("span", "preview-time", timecode(0));
  const caption = h("div", "preview-caption", captionLabel, captionTime);
  const frame = h("div", "preview-frame", stageHost, caption);
  const preview = h("div", "preview", backdrop, frame);

  const content = h("div", "controls-inner", null);
  const scroller = h("div", "controls", content);
  const main = h("main", "main", preview, scroller);
  root.replaceChildren(h("div", "shell", nav, main));

  /* ---------- state + commit ---------- */
  let rules: Rule[] = [];
  let recentSaved: string[] = [];
  const rememberSaved = () => {
    const key = JSON.stringify(s);
    recentSaved = [...recentSaved.slice(-4), key];
  };
  rememberSaved();

  const syncRules = () => {
    for (const r of rules) r.row.classList.toggle("is-disabled", !r.when());
  };

  const ctx: Ctx = {
    get: () => s,
    commit(mut) {
      mut(s);
      renderer.setSettings(s);
      rememberSaved();
      saveSettings(s);
      syncRules();
    },
    enableWhen(rowEl, when) {
      rules.push({ row: rowEl, when });
    },
    rebuild: () => renderControls(),
    mirror,
  };

  let observer: IntersectionObserver | null = null;
  function renderControls(): void {
    rules = [];
    const built = SECTIONS.map((def) => def.build(ctx));
    content.replaceChildren(...built);
    observer?.disconnect();
    observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) setActive((e.target as HTMLElement).dataset.section ?? "");
        }
      },
      { root: scroller, rootMargin: "-8% 0px -80% 0px" },
    );
    for (const sec of built) observer.observe(sec);
    syncRules();
  }

  function setActive(id: string): void {
    for (const b of navButtons) {
      const on = b.dataset.target === id;
      b.classList.toggle("is-active", on);
      if (on) b.setAttribute("aria-current", "true");
      else b.removeAttribute("aria-current");
    }
  }

  function scrollTo(id: string): void {
    const sec = content.querySelector<HTMLElement>(`[data-section="${id}"]`);
    if (!sec) return;
    scroller.scrollTo({ top: sec.offsetTop - 16, behavior: "smooth" });
    setActive(id);
  }

  /* ---------- preview ---------- */
  let previewCore: LyricsCore = mirror;
  const renderer = createRenderer(stageHost, previewCore, s, { preview: true });

  // Side the real widget sits on, mirrored by the preview. Exact source: the widget window's own
  // monitor (trackScreenSide by label). Fallback: the widget rect on the desktop snapshot, which spans
  // the virtual desktop, so it is only an approximation on multi-monitor setups.
  const forcedSide = devSide();
  let previewSide: ScreenSide | null = null;
  let sideFromWindow = false;
  const showSide = (next: ScreenSide) => {
    previewSide = next;
    renderer.setScreenSide(next);
  };
  mountWallpaper(backdrop, preview, stageHost, (shot) => {
    if (forcedSide || sideFromWindow) return;
    const w = shot.widget;
    showSide(classifySide(w.x + w.w / 2, 0, shot.desktop.w, previewSide));
  });
  if (forcedSide) {
    showSide(forcedSide);
  } else {
    void trackScreenSide(
      (next) => {
        sideFromWindow = true;
        showSide(next);
      },
      { label: "widget" },
    );
  }

  function syncPreview(): void {
    const useMirror = mirror.getSnapshot().playback.track !== null;
    const next: LyricsCore = useMirror ? mirror : demo;
    if (next !== previewCore) {
      if (next === demo) demo.start();
      else demo.stop();
      previewCore = next;
      renderer.setCore(next);
    }
    const title = next.getSnapshot().playback.track?.title;
    captionLabel.textContent = next === mirror && title ? `Live · ${title}` : "Sample";
  }
  setInterval(syncPreview, 2000);
  setInterval(() => {
    captionTime.textContent = timecode(previewCore.getFrame().positionMs);
  }, 100);
  syncPreview();

  renderControls();
  setActive(SECTIONS[0]!.id);

  /* ---------- external changes (tray toggles etc.) ---------- */
  if (!inTauri) return;
  await onEvent("settings://changed", (json) => {
    const incoming = parseSettings(json);
    const key = JSON.stringify(incoming);
    if (recentSaved.includes(key)) return; // echo of our own save
    s = incoming;
    rememberSaved();
    renderer.setSettings(s);
    renderControls();
  });
}

/** Dev only: `settings.html#side=right` pins the preview's screen side for visual checks. */
function devSide(): ScreenSide | null {
  if (!import.meta.env.DEV || location.hash.length < 2) return null;
  const v = new URLSearchParams(location.hash.slice(1)).get("side");
  return v === "left" || v === "center" || v === "right" ? v : null;
}

/** Dev only: `settings.html#display.mode=kinetic&font.sizePx=40` overrides settings for visual checks. */
function devOverrides(s: Settings): Settings {
  if (!import.meta.env.DEV || location.hash.length < 2) return s;
  for (const [path, raw] of new URLSearchParams(location.hash.slice(1))) {
    if (path === "side") continue; // see devSide()
    const keys = path.split(".");
    let obj = s as unknown as Record<string, unknown>;
    for (const k of keys.slice(0, -1)) obj = obj[k] as Record<string, unknown>;
    const last = keys[keys.length - 1]!;
    const cur = obj[last];
    obj[last] = typeof cur === "number" ? Number(raw) : typeof cur === "boolean" ? raw === "true" : raw;
  }
  return s;
}
