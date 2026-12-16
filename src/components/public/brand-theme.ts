import type { CSSProperties } from "react";
import { contrast, ensureContrast, mix, normalizeHex, readableOn } from "@/lib/color";

export interface BrandTheme {
  /** Button and selected-state background. */
  fill: string;
  /** Text on `fill`. */
  onFill: string;
  /** Hover state of `fill`. */
  strong: string;
  /** Text, links and icons in the brand colour on a white or paper background. */
  ink: string;
  /** Tinted background for selected cards and highlights. */
  soft: string;
}

const WHITE = "#ffffff";

/**
 * Turns a contractor's brand colours into the handful a public page needs.
 * Contractors pick anything from cream to black, so every value is checked
 * against what it sits on. A primary too pale to carry a button hands that
 * job to the brand's own dark colour and stays on as the tint, which keeps
 * the brand's feel without a washed-out or muddy button.
 */
export function brandTheme(colors: { primary: string; ink?: string }): BrandTheme {
  const base = normalizeHex(colors.primary, "#16324f");
  const pale = contrast(base, WHITE) < 1.8;
  const dark = colors.ink ? normalizeHex(colors.ink, "#0b1220") : null;
  const fill = !pale ? base : dark && contrast(dark, WHITE) >= 3 ? dark : ensureContrast(base, WHITE, 3);
  const onFill = readableOn(fill);
  const ink = ensureContrast(pale ? fill : base, WHITE, 4.5);
  return {
    fill,
    onFill,
    // Hover moves toward the text colour, so it is visible on near-black and near-white brands alike.
    strong: mix(fill, onFill, 0.14),
    ink,
    soft: pale ? mix(base, WHITE, 0.6) : mix(ink, WHITE, 0.9),
  };
}

/** Inline style that themes everything inside it (the UI primitives read these variables). */
export function brandStyle(colors: { primary: string; ink?: string }): CSSProperties {
  const theme = brandTheme(colors);
  return {
    "--brand": theme.fill,
    "--brand-strong": theme.strong,
    "--on-brand": theme.onFill,
    "--brand-soft": theme.soft,
    "--brand-ink": theme.ink,
  } as CSSProperties;
}
