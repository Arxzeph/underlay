export type Child = Node | string | false | null | undefined;

/** Tiny element builder. `cls` may be null. Strings become text nodes. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string | null, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const k of kids) {
    if (!k) continue;
    node.append(typeof k === "string" ? document.createTextNode(k) : k);
  }
  return node;
}

/** Clamps v into [min, max]. */
export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
