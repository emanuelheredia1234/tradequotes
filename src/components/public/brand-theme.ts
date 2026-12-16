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
 * Turns a contractor's primary colour into the handful of colours a public
 * page needs. Contractors pick anything from cream to black, so every value
 * is checked against what it sits on: a pale primary still gives a button
 * that stands out from the page and text that can be read on white.
 */
export function brandTheme(colors: { primary: string }): BrandTheme {
  const base = normalizeHex(colors.primary, "#16324f");
  // A button barely darker than the page reads as disabled; deepen it until it holds its own.
  const fill = contrast(base, WHITE) < 1.8 ? ensureContrast(base, WHITE, 3) : base;
  const onFill = readableOn(fill);
  const ink = ensureContrast(base, WHITE, 4.5);
  return {
    fill,
    onFill,
    // Hover moves toward the text colour, so it is visible on near-black and near-white brands alike.
    strong: mix(fill, onFill, 0.14),
    ink,
    soft: mix(ink, WHITE, 0.9),
  };
}

/** Inline style that themes everything inside it (the UI primitives read these variables). */
export function brandStyle(colors: { primary: string }): CSSProperties {
  const theme = brandTheme(colors);
  return {
    "--brand": theme.fill,
    "--brand-strong": theme.strong,
    "--on-brand": theme.onFill,
    "--brand-soft": theme.soft,
    "--brand-ink": theme.ink,
  } as CSSProperties;
}
