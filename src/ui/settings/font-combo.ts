import { call } from "../../ipc";
import { BUNDLED_FONTS } from "../fonts";
import { clamp, h } from "./dom";

const ROW_H = 28;
const VIEW_H = 240;
const POOL = Math.ceil(VIEW_H / ROW_H) + 2;
/** Used when list_fonts fails or returns nothing (e.g. plain browser dev). Bundled fonts are always listed. */
const FALLBACK_FONTS = ["Segoe UI", "Segoe UI Variable Display", "Segoe UI Variable Text", "Georgia", "Consolas", "Arial"];

/** Loads installed font names once (shared by all combos). Falls back to a short list when the call fails. */
let fontsPromise: Promise<string[]> | null = null;
export function loadFonts(): Promise<string[]> {
  fontsPromise ??= call("list_fonts", {}).then(
    (list) => (list.length > 0 ? list : FALLBACK_FONTS),
    () => FALLBACK_FONTS,
  );
  return fontsPromise;
}

/** One virtual row: a non-selectable group heading or a font family. */
type Entry = { kind: "heading"; text: string } | { kind: "font"; name: string };

/** Entries for the groups, optionally narrowed by a lowercase query. Empty groups get no heading. */
function buildEntries(groups: { title: string; names: string[] }[], query: string): Entry[] {
  const out: Entry[] = [];
  for (const g of groups) {
    const names = query ? g.names.filter((n) => n.toLowerCase().includes(query)) : g.names;
    if (names.length === 0) continue;
    out.push({ kind: "heading", text: g.title });
    for (const name of names) out.push({ kind: "font", name });
  }
  return out;
}

/**
 * Searchable font picker. Bundled fonts come first under "Included", installed system fonts under
 * "Installed". Only ~POOL row elements exist; they are re-pointed on scroll. Each font row is set in its own font.
 */
export function fontCombo(value: string, onChange: (family: string) => void): HTMLDivElement {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "combo-input";
  input.value = value;
  input.spellcheck = false;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-label", "font family");
  input.setAttribute("aria-expanded", "false");

  const list = h("div", "combo-list");
  list.hidden = true;
  const spacer = h("div", "combo-spacer");
  const rows = h("div", "combo-rows");
  list.append(spacer, rows);
  list.setAttribute("role", "listbox");

  const pool: HTMLButtonElement[] = [];
  for (let i = 0; i < POOL; i++) {
    const b = h("button", "combo-row", null);
    b.type = "button";
    b.setAttribute("role", "option");
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      if (b.dataset.name) pick(b.dataset.name);
    });
    pool.push(b);
  }
  rows.append(...pool);

  const bundledNames = BUNDLED_FONTS.map((f) => f.family);
  let installed: string[] = [];
  let entries: Entry[] = [];
  /** Text the user typed since the list opened. Empty = show everything (the input shows the current value). */
  let query = "";
  let firstIdx = -1;
  let current = value;
  const wrap = h("div", "combo", input, list);

  function pick(name: string): void {
    current = name;
    input.value = name;
    close();
    onChange(name);
  }

  function close(): void {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
  }

  function groups(): { title: string; names: string[] }[] {
    const bundledSet = new Set(bundledNames);
    return [
      { title: "Included", names: bundledNames },
      { title: "Installed", names: installed.filter((n) => !bundledSet.has(n)) },
    ];
  }

  function applyFilter(): void {
    entries = buildEntries(groups(), query);
    spacer.style.height = `${entries.length * ROW_H}px`;
    firstIdx = -1;
    renderWindow(true);
  }

  function renderWindow(force: boolean): void {
    const start = clamp(Math.floor(list.scrollTop / ROW_H) - 1, 0, Math.max(0, entries.length - 1));
    if (!force && start === firstIdx) return;
    firstIdx = start;
    rows.style.transform = `translateY(${start * ROW_H}px)`;
    for (let i = 0; i < pool.length; i++) {
      const b = pool[i]!;
      const e = entries[start + i];
      if (e === undefined) {
        b.hidden = true;
        continue;
      }
      b.hidden = false;
      if (e.kind === "heading") {
        b.textContent = e.text;
        b.dataset.name = "";
        b.disabled = true;
        b.removeAttribute("aria-selected");
        b.classList.add("is-heading");
        b.classList.remove("is-current");
        b.style.fontFamily = "";
        continue;
      }
      b.disabled = false;
      b.classList.remove("is-heading");
      b.textContent = e.name;
      b.dataset.name = e.name;
      b.style.fontFamily = `"${e.name.replace(/"/g, "")}", system-ui, sans-serif`;
      b.setAttribute("aria-selected", String(e.name === current));
      b.classList.toggle("is-current", e.name === current);
    }
  }

  function open(): void {
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    query = "";
    applyFilter();
    const idx = entries.findIndex((e) => e.kind === "font" && e.name === current);
    if (idx >= 0) list.scrollTop = Math.max(0, idx * ROW_H - VIEW_H / 2);
    renderWindow(true);
  }

  input.addEventListener("focus", () => {
    input.select();
    open();
  });
  input.addEventListener("input", () => {
    if (list.hidden) open();
    query = input.value.trim().toLowerCase();
    applyFilter();
    list.scrollTop = 0;
    renderWindow(true);
  });
  input.addEventListener("blur", () => {
    close();
    input.value = current;
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      input.value = current;
      close();
      input.blur();
    }
    if (e.key === "Enter") {
      const first = entries.find((x): x is { kind: "font"; name: string } => x.kind === "font");
      if (first) pick(first.name);
      else input.blur();
    }
  });
  list.addEventListener("scroll", () => renderWindow(false));

  void loadFonts().then((names) => {
    installed = names;
    if (!list.hidden) applyFilter();
  });

  return wrap;
}
