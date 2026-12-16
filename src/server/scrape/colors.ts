import "server-only";
import type { CheerioAPI } from "cheerio";
import sharp from "sharp";
import { contrast, darken, hue, isNeutral, lighten, luminance, normalizeHex, parseHex, saturation, toHex } from "@/lib/color";
import { baseUrl, resolveUrl, siteKey } from "./extract";

/**
 * Brand colour detection. Colours are gathered from what the site declares (theme-color, CSS)
 * and from the logo's pixels, then reduced to a primary and an accent.
 */

export type ColorSource = "theme" | "css" | "logo";

export interface ColorCandidate {
  hex: string;
  /** Relative importance within its own source; sources are balanced against each other when picking. */
  weight: number;
  source: ColorSource;
}

// ───────────────────────────── Parsing CSS colours ─────────────────────────────

const MAX_CSS_CHARS = 600_000;
const COLOR_TOKEN = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\([^()]{1,80}\)/gi;

function channel(token: string, scale: number): number {
  const value = parseFloat(token);
  return token.trim().endsWith("%") ? (value / 100) * scale : value;
}

function hslToHex(h: number, s: number, l: number): string {
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const sector = (((h % 360) + 360) % 360) / 60;
  const x = chroma * (1 - Math.abs((sector % 2) - 1));
  const [r, g, b] = [
    [chroma, x, 0],
    [x, chroma, 0],
    [0, chroma, x],
    [0, x, chroma],
    [x, 0, chroma],
    [chroma, 0, x],
  ][Math.min(5, Math.floor(sector))] as [number, number, number];
  const m = l - chroma / 2;
  return toHex({ r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 });
}

/**
 * Converts one CSS colour (`#rgb`, `#rrggbbaa`, `rgb()`, `hsl()`, legacy or modern syntax) to `#rrggbb`.
 * Returns null for anything else and for colours that are mostly transparent.
 */
export function parseCssColor(token: string): string | null {
  const value = token.trim().toLowerCase();
  if (value.startsWith("#")) {
    const digits = value.slice(1);
    if (!/^[0-9a-f]+$/.test(digits) || ![3, 4, 6, 8].includes(digits.length)) return null;
    const short = digits.length <= 4;
    const alphaHex = short ? digits.slice(3).repeat(2) : digits.slice(6);
    if (alphaHex && parseInt(alphaHex, 16) < 128) return null;
    return normalizeHex(short ? digits.slice(0, 3) : digits.slice(0, 6), "") || null;
  }
  const fn = value.match(/^(rgb|hsl)a?\(([^()]+)\)$/);
  if (!fn) return null;
  const parts = fn[2]!.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3 || parts.slice(0, 3).some((part) => Number.isNaN(parseFloat(part)))) return null;
  if (parts[3] !== undefined && channel(parts[3], 1) < 0.5) return null;
  if (fn[1] === "rgb") return toHex({ r: channel(parts[0]!, 255), g: channel(parts[1]!, 255), b: channel(parts[2]!, 255) });
  const clamp = (n: number) => Math.max(0, Math.min(1, n));
  return hslToHex(parseFloat(parts[0]!), clamp(parseFloat(parts[1]!) / 100), clamp(parseFloat(parts[2]!) / 100));
}

// ───────────────────────────── Weighing declarations ─────────────────────────────

/** Selectors for the parts of a page that carry the brand: buttons, links, header, hero. */
const BRAND_SELECTOR = /button|btn|cta|header|nav|hero|banner|primary|brand|accent|link|:root|(^|[\s,>+~])a(?=[:.\s,[]|$)/i;
/** Palettes shipped by the CMS for every site; they say nothing about this business. */
const STOCK_SELECTOR = /\.has-[\w-]+-(background-)?color|#wpadminbar|\.wp-block-|\.woocommerce-/i;
const STOCK_PROPERTY = /^--wp--preset|^--wp-admin|^--bs-/i;
const BRAND_VARIABLE = /^--.*(primary|brand|accent|main|theme|button|link)/i;

function propertyWeight(property: string): number {
  if (BRAND_VARIABLE.test(property)) return 4;
  if (property.startsWith("background")) return 2;
  if (property === "color") return 1.5;
  if (/^(border|outline|fill|stroke)/.test(property)) return 1;
  return 0.5;
}

function addDeclarations(totals: Map<string, number>, selector: string, body: string): void {
  if (STOCK_SELECTOR.test(selector)) return;
  const emphasis = BRAND_SELECTOR.test(selector) ? 3 : 1;
  for (const declaration of body.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon < 1) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    if (STOCK_PROPERTY.test(property)) continue;
    const value = declaration.slice(colon + 1, colon + 501);
    for (const token of value.match(COLOR_TOKEN) ?? []) {
      const hex = parseCssColor(token);
      if (!hex || isNeutral(hex)) continue;
      totals.set(hex, (totals.get(hex) ?? 0) + propertyWeight(property) * emphasis);
    }
  }
}

/**
 * Removes comments and `url(...)` payloads. Inline data URIs can be megabytes long and
 * fragment identifiers such as `sprite.svg#abcdef` would otherwise be read as colours.
 */
function stripCssNoise(css: string): string {
  return stripUrls(css.slice(0, MAX_CSS_CHARS).replace(/\/\*[^]*?(\*\/|$)/g, " "));
}

/**
 * Replaces every `url(...)` with `url()` in one pass. A regular expression for this backtracks
 * quadratically on "url(url(url(..." without a closing parenthesis (minutes on 1 MB). An
 * unterminated `url(` swallows the rest, as it does in a browser.
 */
function stripUrls(css: string): string {
  const opener = /url\(/gi;
  const out: string[] = [];
  let from = 0;
  for (let found = opener.exec(css); found; found = opener.exec(css)) {
    out.push(css.slice(from, found.index), "url()");
    let i = opener.lastIndex;
    while (/\s/.test(css[i] ?? "")) i++;
    const quote = css[i];
    if (quote === '"' || quote === "'") {
      const closing = css.indexOf(quote, i + 1);
      i = closing === -1 ? css.length : closing + 1;
    }
    const end = css.indexOf(")", i);
    from = end === -1 ? css.length : end + 1;
    opener.lastIndex = from;
  }
  out.push(css.slice(from));
  return out.join("");
}

function toCandidates(totals: Map<string, number>, source: ColorSource, limit = 40): ColorCandidate[] {
  return [...totals]
    .map(([hex, weight]) => ({ hex, weight, source }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, limit);
}

function scanStylesheet(totals: Map<string, number>, source: string): void {
  const css = stripCssNoise(source);
  // One linear pass over the braces. At-rule preludes (@media ...) are "selectors" with no
  // declaration body of their own, so nested rules fall out naturally.
  let boundary = 0;
  let selector: string | null = null;
  for (let i = 0; i < css.length; i++) {
    const char = css[i];
    if (char === "{") {
      selector = css.slice(Math.max(boundary, i - 400), i);
      boundary = i + 1;
    } else if (char === "}") {
      if (selector !== null) addDeclarations(totals, selector, css.slice(boundary, i));
      selector = null;
      boundary = i + 1;
    }
  }
}

/** Non-neutral colours used in a stylesheet, weighted by how brand-relevant each use is. */
export function colorsFromCss(css: string): ColorCandidate[] {
  const totals = new Map<string, number>();
  scanStylesheet(totals, css);
  return toCandidates(totals, "css");
}

/** Colours a page declares itself: theme-color, `<style>` blocks and inline `style` attributes. */
export function colorsFromHtml($: CheerioAPI): ColorCandidate[] {
  const totals = new Map<string, number>();
  $("style").each((_, el) => scanStylesheet(totals, $(el).text()));
  $("[style]")
    .slice(0, 2000)
    .each((_, el) => {
      // Written as a CSS selector so inline styles are weighed by the same rules as stylesheets.
      const id = el.attribs.id ? `#${el.attribs.id}` : "";
      const classes = (el.attribs.class ?? "").split(/\s+/).filter(Boolean).map((name) => `.${name}`).join("");
      const selector = `${el.name}${id}${classes}`;
      addDeclarations(totals, selector, stripCssNoise(el.attribs.style ?? ""));
    });
  const candidates = toCandidates(totals, "css");

  const declared = $('meta[name="theme-color" i]').first().attr("content") ?? $('meta[name="msapplication-TileColor" i]').first().attr("content");
  const theme = declared ? parseCssColor(declared) : null;
  if (theme && !isNeutral(theme)) candidates.push({ hex: theme, weight: 1, source: "theme" });
  return candidates;
}

const VENDOR_STYLESHEET = /wp-includes|\/plugins\/|font-?awesome|bootstrap|dashicons|swiper|slick|lightbox|fancybox|animate|normalize|reset|jquery|elementor\/assets\/lib/i;
const THEME_STYLESHEET = /\/themes\/|\/uploads\/elementor\/css|style|theme|main|custom|site|app|global|brand/i;

/**
 * Same-site stylesheets most likely to hold the brand colours: the theme's own files first,
 * library and plugin CSS last.
 */
export function brandStylesheetUrls($: CheerioAPI, pageUrl: string, limit = 3): string[] {
  const site = siteKey(pageUrl);
  const base = baseUrl($, pageUrl);
  const urls: string[] = [];
  $('link[rel~="stylesheet" i][href]').each((_, el) => {
    // Relative hrefs resolve against <base href> like every other link; the same-site check below still applies.
    const url = resolveUrl(el.attribs.href, base);
    if (url && siteKey(url) === site && !urls.includes(url)) urls.push(url);
  });
  const rank = (url: string) => (VENDOR_STYLESHEET.test(url) ? 2 : THEME_STYLESHEET.test(new URL(url).pathname) ? 0 : 1);
  return urls.sort((a, b) => rank(a) - rank(b)).slice(0, limit);
}

// ───────────────────────────── Logo pixels ─────────────────────────────

const SAMPLE_SIZE = 64;
/** A colour must cover this share of the logo's coloured pixels to count; below it is anti-aliasing. */
const MIN_PIXEL_SHARE = 0.04;
/** RGB distance within which two quantisation buckets hold the same colour. */
const MERGE_DISTANCE = 24;

interface Bucket {
  r: number;
  g: number;
  b: number;
  count: number;
}

/** Dominant non-neutral colours of an image, by coarse quantisation of a small copy. */
export async function colorsFromImage(data: Buffer): Promise<ColorCandidate[]> {
  let pixels: Buffer;
  try {
    pixels = await sharp(data, { limitInputPixels: 50_000_000, density: 96 })
      // Nearest-neighbour sampling: smoothing kernels invent in-between and overshooting colours at edges.
      .resize(SAMPLE_SIZE, SAMPLE_SIZE, { fit: "inside", withoutEnlargement: true, kernel: "nearest" })
      .toColourspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer();
  } catch {
    return [];
  }
  const buckets = new Map<number, Bucket>();
  let counted = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const [r, g, b, alpha] = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!, pixels[i + 3]!];
    // Transparent, white, black and grey pixels are background or outline, not brand colour.
    if (alpha < 128 || isNeutral(toHex({ r, g, b }))) continue;
    // 16 levels per channel: coarse enough to merge JPEG noise, fine enough to keep distinct hues apart.
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bucket = buckets.get(key) ?? { r: 0, g: 0, b: 0, count: 0 };
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    bucket.count++;
    buckets.set(key, bucket);
    counted++;
  }
  // A colour sitting on a bucket boundary is split between neighbours by compression noise; join them again.
  const merged: Bucket[] = [];
  for (const bucket of [...buckets.values()].sort((a, b) => b.count - a.count)) {
    const mean = (b: Bucket) => ({ r: b.r / b.count, g: b.g / b.count, b: b.b / b.count });
    const own = mean(bucket);
    const home = merged.find((other) => {
      const theirs = mean(other);
      return Math.hypot(own.r - theirs.r, own.g - theirs.g, own.b - theirs.b) < MERGE_DISTANCE;
    });
    if (home) {
      home.r += bucket.r;
      home.g += bucket.g;
      home.b += bucket.b;
      home.count += bucket.count;
    } else {
      merged.push({ ...bucket });
    }
  }
  return merged
    .filter((bucket) => bucket.count / counted >= MIN_PIXEL_SHARE)
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)
    .map((bucket) => ({
      hex: toHex({ r: bucket.r / bucket.count, g: bucket.g / bucket.count, b: bucket.b / bucket.count }),
      weight: bucket.count / counted,
      source: "logo" as const,
    }));
}

// ───────────────────────────── Choosing ─────────────────────────────

/** How much each source contributes in total, however many colours it reports. */
const SOURCE_BUDGET: Record<ColorSource, number> = { theme: 4, css: 10, logo: 8 };
/** RGB distance under which two colours are the same brand colour written twice. */
const SAME_COLOR_DISTANCE = 48;
const MIN_HUE_GAP = 30;
/** Below this share of the primary's score a colour is a one-off (an error message, a badge), not an accent. */
const MIN_ACCENT_SHARE = 0.12;
/** Matches the threshold the brand kit applies: a closer accent disappears on primary-coloured panels. */
const MIN_ACCENT_CONTRAST = 1.6;
const DARK_TEXT = "#0b1220";

interface Cluster {
  hex: string;
  score: number;
  sources: Set<ColorSource>;
}

function distance(a: string, b: string): number {
  const x = parseHex(a);
  const y = parseHex(b);
  return Math.hypot(x.r - y.r, x.g - y.g, x.b - y.b);
}

function hueGap(a: string, b: string): number {
  const gap = Math.abs(hue(a) - hue(b));
  return Math.min(gap, 360 - gap);
}

/** A brand colour has to carry text: white or dark ink must be readable on it. */
function carriesText(hex: string): boolean {
  return Math.max(contrast(hex, "#ffffff"), contrast(hex, DARK_TEXT)) >= 4.5;
}

function cluster(candidates: ColorCandidate[]): Cluster[] {
  const usable = candidates
    .filter((c) => /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c.hex.trim()) && c.weight > 0 && Number.isFinite(c.weight))
    .map((c) => ({ ...c, hex: normalizeHex(c.hex) }))
    .filter((c) => !isNeutral(c.hex) && carriesText(c.hex));
  const totals: Record<ColorSource, number> = { theme: 0, css: 0, logo: 0 };
  for (const c of usable) totals[c.source] += c.weight;

  const scored = usable.map((c) => ({ ...c, score: (c.weight / totals[c.source]) * SOURCE_BUDGET[c.source] })).sort((a, b) => b.score - a.score);
  const clusters: Cluster[] = [];
  for (const c of scored) {
    const home = clusters.find((existing) => distance(existing.hex, c.hex) < SAME_COLOR_DISTANCE);
    if (home) {
      home.score += c.score;
      home.sources.add(c.source);
    } else {
      clusters.push({ hex: c.hex, score: c.score, sources: new Set([c.source]) });
    }
  }
  for (const entry of clusters) {
    // Agreement between the logo and the stylesheet is the strongest evidence there is;
    // vivid colours beat muddy ones of similar frequency.
    entry.score *= (entry.sources.size > 1 ? 1.5 : 1) * (0.6 + 0.4 * saturation(entry.hex));
  }
  return clusters.sort((a, b) => b.score - a.score);
}

/** A lighter or darker shade of the primary, for sites that only use one colour. */
function tonalAccent(primary: string): string {
  const shift = luminance(primary) > 0.3 ? darken : lighten;
  for (let amount = 0.35; amount <= 0.9; amount += 0.1) {
    const shade = shift(primary, amount);
    if (contrast(shade, primary) >= MIN_ACCENT_CONTRAST) return shade;
  }
  return shift(primary, 0.9);
}

/**
 * Picks the primary brand colour and an accent that is visibly different from it: another hue
 * the site really uses when there is one, otherwise a shade of the primary. Null when the
 * candidates hold no usable colour at all.
 */
export function pickBrandColors(candidates: ColorCandidate[]): { primary: string; accent: string } | null {
  const clusters = cluster(candidates);
  const primary = clusters[0];
  if (!primary) return null;
  const accent = clusters.slice(1).find(
    (entry) =>
      entry.score >= primary.score * MIN_ACCENT_SHARE &&
      hueGap(entry.hex, primary.hex) >= MIN_HUE_GAP &&
      contrast(entry.hex, primary.hex) >= MIN_ACCENT_CONTRAST,
  );
  return { primary: primary.hex, accent: accent?.hex ?? tonalAccent(primary.hex) };
}
