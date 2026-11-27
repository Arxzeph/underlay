import type { LyricsCore, Settings } from "../../types";
import { h } from "./dom";

/** What every settings section needs from the window shell. */
export interface Ctx {
  /** Current settings object (read-only by convention; mutate via commit). */
  get(): Settings;
  /** Mutates settings, pushes to the preview immediately and schedules a debounced save. */
  commit(mut: (s: Settings) => void): void;
  /** Registers a row that is dimmed when `when()` returns false. Re-evaluated after every commit. */
  enableWhen(row: HTMLElement, when: () => boolean): void;
  /** Re-renders every section (used after discrete changes such as presets or reset). */
  rebuild(): void;
  /** The account/mirror core; sections may read its snapshot and call login/logout. */
  mirror: LyricsCore;
}

/** Section wrapper: anchor id for sidebar navigation plus a 20px/600 heading. */
export function section(id: string, title: string, ...kids: (Node | null)[]): HTMLElement {
  const sec = h("section", "section", h("h2", "section-title", title));
  sec.id = `sec-${id}`;
  sec.dataset.section = id;
  for (const k of kids) if (k) sec.append(k);
  return sec;
}

/** 13px fg sub-group heading inside a section (not a card). */
export function subhead(text: string): HTMLElement {
  return h("h3", "subhead", text);
}
