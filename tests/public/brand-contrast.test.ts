import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contrast } from "@/lib/color";
import { brandTheme } from "@/components/public/brand-theme";

const WHITE = "#ffffff";

/** A spread of contractor colours: light, dark, saturated, mid-tones and the hues where white and black text tie. */
const SAMPLES = ["#f05a1a", "#ff7a00", "#e53935", "#1e88e5", "#43a047", "#7f7f7f", "#808080", "#767676", "#00bcd4", "#ffc107", "#9c27b0", "#16324f", "#000000", "#ffffff", "#fffbe6", "#c4460e"];

describe("public page buttons with any brand colour", () => {
  it.each(SAMPLES)("button labels on %s meet WCAG AA (4.5:1), hovered too", (primary) => {
    const theme = brandTheme({ primary });
    expect(contrast(theme.fill, theme.onFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.strong, theme.onFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.ink, WHITE)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.ink, theme.soft)).toBeGreaterThanOrEqual(4.5);
  });

  it("holds across a sweep of hues and lightness", () => {
    const hex = (n: number) => Math.round(n).toString(16).padStart(2, "0");
    for (let r = 0; r <= 255; r += 51)
      for (let g = 0; g <= 255; g += 51)
        for (let b = 0; b <= 255; b += 51) {
          const theme = brandTheme({ primary: `#${hex(r)}${hex(g)}${hex(b)}` });
          expect(contrast(theme.fill, theme.onFill)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(theme.strong, theme.onFill)).toBeGreaterThanOrEqual(4.5);
        }
  });
});

describe("TradeQuotes app brand tokens", () => {
  const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
  const token = (name: string) => {
    const found = css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`));
    if (!found) throw new Error(`token --color-${name} not found`);
    return found[1];
  };

  it("white button labels on the brand colour and its hover shade meet AA", () => {
    expect(contrast(token("brand"), token("on-brand"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("brand-strong"), token("on-brand"))).toBeGreaterThanOrEqual(4.5);
  });

  it("brand-coloured text is readable on the page, card and tint backgrounds", () => {
    for (const bg of [token("paper"), token("surface")]) expect(contrast(token("brand"), bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("brand-strong"), token("brand-soft"))).toBeGreaterThanOrEqual(4.5);
  });

  it("the favicon uses the same brand colour as the app", () => {
    const icon = readFileSync(path.join(process.cwd(), "src/app/icon.svg"), "utf8");
    expect(icon).toContain(token("brand"));
  });
});
