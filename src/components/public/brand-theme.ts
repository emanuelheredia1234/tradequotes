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
/** The darkest neutral that brand-coloured text sits on (`--color-sunken`, used for summary boxes). */
const SUNKEN = "#f0ede5";
const BLACK = "#000000";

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
  const chosen = !pale ? base : dark && contrast(dark, WHITE) >= 3 ? dark : ensureContrast(base, WHITE, 7);
  // Near the point where white and dark text tie (bright reds and oranges) neither reaches 4.5:1,
  // so the button is darkened just enough for white labels to pass WCAG AA.
  const fill = contrast(chosen, readableOn(chosen)) >= 4.5 ? chosen : ensureContrast(chosen, WHITE, 4.5);
  const onFill = readableOn(fill);
  // Brand-coloured text appears on white cards, on the sunken summary boxes and on the brand tint.
  let ink = ensureContrast(pale ? fill : base, SUNKEN, 4.5);
  const soft = pale ? mix(base, WHITE, 0.6) : mix(ink, WHITE, 0.9);
  ink = ensureContrast(ink, soft, 4.5);
  return { fill, onFill, strong: hoverOf(fill, onFill), ink, soft };
}

/**
 * Hover shade of a button. It moves toward the text colour where the text
 * stays readable (the only visible direction on near-black), and away from it
 * otherwise, so a mid-tone button never drops below 4.5:1 while hovered.
 */
function hoverOf(fill: string, onFill: string): string {
  const toward = mix(fill, onFill, 0.14);
  if (contrast(toward, onFill) >= 4.5) return toward;
  return mix(fill, onFill === WHITE ? BLACK : WHITE, 0.14);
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
