import { call } from "../../ipc";
import { clamp, h } from "./dom";

const ROW_H = 28;
const VIEW_H = 240;
const POOL = Math.ceil(VIEW_H / ROW_H) + 2;
const FALLBACK_FONTS = ["Segoe UI", "Segoe UI Variable Display", "Segoe UI Variable Text", "Georgia", "Consolas", "Arial"];

/** Loads installed font names once (shared by all combos). Falls back to a short list outside Tauri. */
let fontsPromise: Promise<string[]> | null = null;
export function loadFonts(): Promise<string[]> {
  fontsPromise ??= call("list_fonts", {}).then(
    (list) => (list.length > 0 ? list : FALLBACK_FONTS),
    () => FALLBACK_FONTS,
  );
  return fontsPromise;
}

/**
 * Searchable font picker. Only ~POOL row elements exist; they are re-pointed on scroll.
 * Each row is set in its own font family.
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
    b.addEventListener("click", () => pick(b.dataset.name ?? value));
    pool.push(b);
  }
  rows.append(...pool);

  let all: string[] = [];
  let filtered: string[] = [];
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

  function applyFilter(): void {
    const q = input.value.trim().toLowerCase();
    filtered = q ? all.filter((f) => f.toLowerCase().includes(q)) : all;
    spacer.style.height = `${filtered.length * ROW_H}px`;
    firstIdx = -1;
    renderWindow(true);
  }

  function renderWindow(force: boolean): void {
    const start = clamp(Math.floor(list.scrollTop / ROW_H) - 1, 0, Math.max(0, filtered.length - 1));
    if (!force && start === firstIdx) return;
    firstIdx = start;
    rows.style.transform = `translateY(${start * ROW_H}px)`;
    for (let i = 0; i < pool.length; i++) {
      const b = pool[i]!;
      const name = filtered[start + i];
      if (name === undefined) {
        b.hidden = true;
        continue;
      }
      b.hidden = false;
      b.textContent = name;
      b.dataset.name = name;
      b.style.fontFamily = `"${name.replace(/"/g, "")}", system-ui, sans-serif`;
      b.setAttribute("aria-selected", String(name === current));
      b.classList.toggle("is-current", name === current);
    }
  }

  function open(): void {
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    applyFilter();
    const idx = filtered.indexOf(current);
    if (idx >= 0) list.scrollTop = Math.max(0, idx * ROW_H - VIEW_H / 2);
    renderWindow(true);
  }

  input.addEventListener("focus", () => {
    input.select();
    open();
  });
  input.addEventListener("input", () => {
    if (list.hidden) open();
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
      const first = filtered[0];
      if (first) pick(first);
      else input.blur();
    }
  });
  list.addEventListener("scroll", () => renderWindow(false));

  void loadFonts().then((names) => {
    all = names;
    if (!list.hidden) applyFilter();
  });

  return wrap;
}
