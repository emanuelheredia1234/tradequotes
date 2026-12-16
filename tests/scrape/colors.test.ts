import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { contrast, hue, isNeutral } from "@/lib/color";
import { brandStylesheetUrls, colorsFromCss, colorsFromHtml, colorsFromImage, parseCssColor, pickBrandColors, type ColorCandidate } from "@/server/scrape/colors";
import { loadHtml } from "@/server/scrape/extract";
import { fixture } from "./helpers";

function hueGap(a: string, b: string): number {
  const gap = Math.abs(hue(a) - hue(b));
  return Math.min(gap, 360 - gap);
}

describe("parseCssColor", () => {
  it("reads hex, rgb() and hsl() in legacy and modern syntax", () => {
    expect(parseCssColor("#0F766E")).toBe("#0f766e");
    expect(parseCssColor("#f80")).toBe("#ff8800");
    expect(parseCssColor("rgb(15, 118, 110)")).toBe("#0f766e");
    expect(parseCssColor("rgb(15 118 110 / 100%)")).toBe("#0f766e");
    expect(parseCssColor("hsl(38, 92%, 50%)")).toBe("#f59f0a");
  });

  it("ignores mostly transparent colours and anything that is not a colour", () => {
    expect(parseCssColor("rgba(15, 118, 110, 0.2)")).toBeNull();
    expect(parseCssColor("#0f766e20")).toBeNull();
    expect(parseCssColor("#12345")).toBeNull();
    expect(parseCssColor("red")).toBeNull();
  });
});

describe("colours from CSS", () => {
  it("weights brand declarations and skips neutrals, CMS presets, comments and url() payloads", () => {
    const candidates = colorsFromHtml(loadHtml(fixture("wordpress-messy.html")));
    const hexes = candidates.map((c) => c.hex);
    expect(hexes[0]).toBe("#0f766e");
    expect(hexes).toContain("#f59e0b");
    // WordPress palette presets, the admin bar, a commented-out rule and a colour inside a data URI.
    for (const absent of ["#cf2e2e", "#ff6900", "#0693e3", "#23282d", "#7c3aed", "#ff00ff", "#abcdef"]) expect(hexes).not.toContain(absent);
    expect(candidates.every((c) => !isNeutral(c.hex))).toBe(true);
    const error = candidates.find((c) => c.hex === "#dc2626")!;
    expect(error.weight).toBeLessThan(candidates[0]!.weight / 10);
  });

  it("reads theme-color as its own source", () => {
    const candidates = colorsFromHtml(loadHtml(fixture("roofing-home.html")));
    expect(candidates).toContainEqual({ hex: "#1d4e89", weight: 1, source: "theme" });
  });

  it("reads a stylesheet", () => {
    const candidates = colorsFromCss(".btn-primary{background:#c2410c;border-color:#c2410c}\nbody{color:#333}\nfooter{background:#1e3a8a}");
    expect(candidates.map((c) => c.hex)).toEqual(["#c2410c", "#1e3a8a"]);
  });

  it("chooses the theme's own same-site stylesheets before library CSS", () => {
    const $ = loadHtml(fixture("roofing-home.html"));
    expect(brandStylesheetUrls($, "https://summitpeakroofing.com/")).toEqual([
      "https://summitpeakroofing.com/wp-content/themes/summit/style.css",
      "https://summitpeakroofing.com/wp-includes/css/dist/block-library/style.min.css",
    ]);
  });
});

describe("colorsFromImage", () => {
  it("finds the dominant colours of a logo and ignores transparent, white and black pixels", async () => {
    // A navy block and a smaller orange block on transparency, with a black outline and white text area.
    const logo = await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([
        { input: await sharp({ create: { width: 120, height: 100, channels: 3, background: "#1e3a8a" } }).png().toBuffer(), left: 0, top: 0 },
        { input: await sharp({ create: { width: 50, height: 60, channels: 3, background: "#ea580c" } }).png().toBuffer(), left: 130, top: 20 },
        { input: await sharp({ create: { width: 10, height: 100, channels: 3, background: "#000000" } }).png().toBuffer(), left: 190, top: 0 },
        { input: await sharp({ create: { width: 40, height: 20, channels: 3, background: "#ffffff" } }).png().toBuffer(), left: 40, top: 40 },
      ])
      .png()
      .toBuffer();
    const colors = await colorsFromImage(logo);
    expect(colors.map((c) => c.hex)).toEqual(["#1e3a8a", "#ea580c"]);
    expect(colors[0]!.weight).toBeGreaterThan(colors[1]!.weight);
    expect(colors.every((c) => c.source === "logo")).toBe(true);
  });

  it("reports a noisy JPEG colour that straddles quantisation levels as one colour", async () => {
    // #30a0f0 sits exactly on bucket boundaries in every channel, the worst case for a 16-level grid.
    const width = 80;
    const height = 80;
    const raw = Buffer.alloc(width * height * 3);
    let seed = 7;
    const noise = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return (seed % 9) - 4;
    };
    for (let i = 0; i < raw.length; i += 3) {
      raw[i] = 0x30 + noise();
      raw[i + 1] = 0xa0 + noise();
      raw[i + 2] = 0xf0 + noise();
    }
    const jpeg = await sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 70 }).toBuffer();
    const colors = await colorsFromImage(jpeg);
    expect(colors).toHaveLength(1);
    expect(contrast(colors[0]!.hex, "#30a0f0")).toBeLessThan(1.05);
    expect(colors[0]!.weight).toBeCloseTo(1, 5);
  });

  it("returns nothing for data that is not an image", async () => {
    expect(await colorsFromImage(Buffer.from("<html>not an image</html>"))).toEqual([]);
  });
});

describe("pickBrandColors", () => {
  const css = (hex: string, weight: number): ColorCandidate => ({ hex, weight, source: "css" });

  it("returns null when there is nothing usable", () => {
    expect(pickBrandColors([])).toBeNull();
    expect(pickBrandColors([css("#ffffff", 10), css("#f3f4f6", 5), css("#111111", 8), css("#808080", 2)])).toBeNull();
    expect(pickBrandColors([css("not-a-colour", 4), css("#0f766e", Number.NaN)])).toBeNull();
  });

  it("picks the most used colour and a clearly different accent", () => {
    const picked = pickBrandColors([css("#0f766e", 30), css("#0d6861", 6), css("#f59e0b", 18), css("#dc2626", 1)])!;
    expect(picked).toEqual({ primary: "#0f766e", accent: "#f59e0b" });
  });

  it("treats near-duplicates as one colour, so a hover shade is not chosen as the accent", () => {
    const picked = pickBrandColors([css("#1d4ed8", 10), css("#1e40af", 9), css("#2563eb", 8)])!;
    expect(picked.primary).toBe("#1d4ed8");
    expect(contrast(picked.accent, picked.primary)).toBeGreaterThanOrEqual(1.6);
  });

  it("derives a tonal accent when the site uses a single colour", () => {
    const picked = pickBrandColors([{ hex: "#1d4e89", weight: 1, source: "theme" }])!;
    expect(picked.primary).toBe("#1d4e89");
    expect(picked.accent).not.toBe(picked.primary);
    expect(contrast(picked.accent, picked.primary)).toBeGreaterThanOrEqual(1.6);
  });

  it("prefers a colour the logo and stylesheet agree on over a busier stylesheet-only colour", () => {
    const picked = pickBrandColors([css("#0ea5e9", 20), css("#c2410c", 14), { hex: "#c2410c", weight: 0.7, source: "logo" }, { hex: "#1f2937", weight: 0.3, source: "logo" }])!;
    expect(picked).toEqual({ primary: "#c2410c", accent: "#0ea5e9" });
  });

  it("skips an accent that would vanish on the primary even if it is used often", () => {
    // Purple and burnt orange differ in hue but have almost the same lightness.
    const picked = pickBrandColors([css("#c2410c", 30), css("#7c3aed", 20), css("#1e3a8a", 8)])!;
    expect(picked).toEqual({ primary: "#c2410c", accent: "#1e3a8a" });
  });

  it("only returns colours that can carry white or dark text and accents of another hue", () => {
    const picked = pickBrandColors([css("#fde047", 1), css("#ca8a04", 20), css("#a16207", 12), css("#0369a1", 10)])!;
    for (const hex of [picked.primary, picked.accent]) {
      expect(Math.max(contrast(hex, "#ffffff"), contrast(hex, "#0b1220"))).toBeGreaterThanOrEqual(4.5);
    }
    expect(hueGap(picked.primary, picked.accent)).toBeGreaterThanOrEqual(30);
  });
});
