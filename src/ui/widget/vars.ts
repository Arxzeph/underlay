import type { Align, Easing, Settings } from "../../types";

const EASING: Record<Easing, string> = {
  linear: "linear",
  ease: "ease",
  "ease-out": "ease-out",
  "ease-in-out": "ease-in-out",
  spring: "cubic-bezier(0.2, 1.25, 0.3, 1)",
};

/** CSS easing function for an Easing setting. */
export function easingCss(e: Easing): string {
  return EASING[e];
}

/** "#rrggbb" + alpha -> "rgba(r, g, b, a)". Falls back to the input for non-hex values. */
export function hexA(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1]!, 16);
  const a = Math.min(1, Math.max(0, alpha));
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a.toFixed(3)})`;
}

/** Values the renderer resolves from runtime state (screen side, song mood) rather than settings alone. */
export interface VarsView {
  /** Effective alignment, see effectiveAlign(). */
  align: Align;
  /** Effective font family, see effectiveFontFamily(). */
  family: string;
}

/** Maps settings to the CSS custom properties consumed by widget.css. Pure. */
export function computeVars(s: Settings, accent: string | null, view: VarsView): Record<string, string> {
  const c = s.colors;
  const useAccent = c.useAlbumAccent && accent !== null;
  const active = useAccent && accent ? accent : c.active;
  const shadows: string[] = [];
  if (c.glow.enabled) {
    const gc = c.glow.useAccent && accent ? accent : c.glow.color;
    shadows.push(`0 0 ${c.glow.radiusPx}px ${hexA(gc, c.glow.opacity)}`);
  }
  if (c.shadow.enabled) {
    shadows.push(`${c.shadow.offsetX}px ${c.shadow.offsetY}px ${c.shadow.blurPx}px ${hexA(c.shadow.color, c.shadow.opacity)}`);
  }
  const align = view.align;
  const family = view.family.replace(/["\\]/g, "");
  return {
    "--lw-font": `"${family}", "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif`,
    "--lw-weight": String(s.font.weight),
    "--lw-style": s.font.italic ? "italic" : "normal",
    "--lw-size": `${s.font.sizePx}px`,
    "--lw-ls": `${s.font.letterSpacingEm}em`,
    "--lw-lh": String(s.font.lineHeight),
    "--lw-active": active,
    "--lw-inactive": c.inactive,
    "--lw-next": c.next,
    "--lw-inactive-opacity": String(c.inactiveOpacity),
    "--lw-opacity": String(c.opacity),
    "--lw-shadow": shadows.length > 0 ? shadows.join(", ") : "none",
    "--lw-stroke": c.outline.enabled ? `${c.outline.widthPx}px ${c.outline.color}` : "0px transparent",
    "--lw-iscale": String(s.display.inactiveScale),
    "--lw-blur": `${s.animation.inactiveBlurPx}px`,
    "--lw-dur": s.animation.enabled && s.animation.transition !== "none" ? `${s.animation.durationMs}ms` : "0ms",
    "--lw-ease": easingCss(s.animation.easing),
    "--lw-align": align,
    "--lw-origin": align === "left" ? "0% 50%" : align === "right" ? "100% 50%" : "50% 50%",
  };
}
