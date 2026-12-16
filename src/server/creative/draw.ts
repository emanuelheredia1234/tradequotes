import "server-only";
import { Path2D, loadImage, type Canvas, type Image, type SKRSContext2D } from "@napi-rs/canvas";
import sharp from "sharp";
import { rgba } from "@/lib/color";
import type { FontStyle } from "./fonts";

export type Ctx = SKRSContext2D;
export type Drawable = Image | Canvas;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
export const inset = (r: Rect, by: number): Rect => ({ x: r.x + by, y: r.y + by, w: r.w - by * 2, h: r.h - by * 2 });

// ───────────────────────────── Text ─────────────────────────────

interface Word {
  text: string;
  accent: boolean;
  width: number;
}

export interface TextLayout {
  lines: Word[][];
  lineWidths: number[];
  size: number;
  /** Distance between baselines. */
  advance: number;
  /** Height of capital letters; the block's top edge is the cap line of the first row. */
  capHeight: number;
  /** Space below the last baseline for descenders. */
  descent: number;
  /** Widest line. */
  width: number;
  /** capHeight + (rows - 1) * advance + descent. */
  height: number;
  font: FontStyle;
  truncated: boolean;
}

function applyFont(ctx: Ctx, font: FontStyle, size: number): void {
  ctx.font = `${font.weight} ${size}px "${font.family}"`;
  ctx.letterSpacing = `${(font.tracking * size).toFixed(2)}px`;
}

/** Emoji and pictographs have no glyphs in the ad fonts and would render as boxes. */
export function cleanText(input: string): string {
  return input
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}\u{1F1E6}-\u{1F1FF}]/gu, "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** Splits "Get a *free* quote" into words, marking the starred ones as accented. */
function tokenize(text: string, upper: boolean): { text: string; accent: boolean }[][] {
  const paragraphs = cleanText(text).split(/\n+/);
  return paragraphs.map((p) => {
    const words: { text: string; accent: boolean }[] = [];
    let accent = false;
    for (const raw of p.split(" ")) {
      if (!raw) continue;
      let w = raw;
      let isAccent = accent;
      if (w.startsWith("*")) {
        isAccent = true;
        accent = true;
        w = w.slice(1);
      }
      if (w.endsWith("*") || /\*[.,!?;:]+$/.test(w)) {
        w = w.replace(/\*(?=[.,!?;:]*$)/, "");
        accent = false;
      }
      w = w.replace(/\*/g, "");
      if (w) words.push({ text: upper ? w.toUpperCase() : w, accent: isAccent });
    }
    return words;
  });
}

function wrapWords(words: Word[], maxWidth: number, space: number): Word[][] {
  const lines: Word[][] = [];
  let line: Word[] = [];
  let width = 0;
  for (const word of words) {
    const next = line.length ? width + space + word.width : word.width;
    if (line.length && next > maxWidth) {
      lines.push(line);
      line = [word];
      width = word.width;
    } else {
      line.push(word);
      width = next;
    }
  }
  if (line.length) lines.push(line);
  return lines;
}

const lineWidth = (line: Word[], space: number) => line.reduce((sum, w) => sum + w.width, 0) + Math.max(0, line.length - 1) * space;

export interface LayoutOptions {
  font: FontStyle;
  size: number;
  maxWidth: number;
  maxLines?: number;
  /** Even out line lengths (for headlines). */
  balance?: boolean;
}

/** Breaks text into lines at a fixed size. */
export function layoutText(ctx: Ctx, text: string, opts: LayoutOptions): TextLayout {
  const { font, maxWidth } = opts;
  const size = opts.size * font.scale;
  applyFont(ctx, font, size);
  const space = ctx.measureText("a a").width - ctx.measureText("aa").width;
  const capHeight = ctx.measureText("H").actualBoundingBoxAscent;
  const descent = font.upper ? size * 0.03 : ctx.measureText("gjpqy").actualBoundingBoxDescent;
  const paragraphs = tokenize(text, font.upper).map((p) => p.map((w) => ({ ...w, width: ctx.measureText(w.text).width })));

  let lines: Word[][] = [];
  for (const words of paragraphs) {
    let wrapped = wrapWords(words, maxWidth, space);
    if (opts.balance && wrapped.length > 1) {
      // Narrow the measure as far as possible without adding a line: evens out ragged headlines.
      let lo = Math.max(...words.map((w) => w.width));
      let hi = maxWidth;
      for (let i = 0; i < 14 && hi - lo > 1; i++) {
        const mid = (lo + hi) / 2;
        if (wrapWords(words, mid, space).length <= wrapped.length) hi = mid;
        else lo = mid;
      }
      wrapped = wrapWords(words, hi, space);
    }
    lines.push(...wrapped);
  }

  let truncated = false;
  if (opts.maxLines && lines.length > opts.maxLines) {
    lines = lines.slice(0, opts.maxLines);
    truncated = true;
    const last = lines[lines.length - 1];
    const ellipsis = ctx.measureText("…").width;
    while (last.length > 1 && lineWidth(last, space) + ellipsis > maxWidth) last.pop();
    const tail = last[last.length - 1];
    tail.text = tail.text.replace(/[.,;:!?-]+$/, "") + "…";
    tail.width = ctx.measureText(tail.text).width;
  }

  const lineWidths = lines.map((l) => lineWidth(l, space));
  const advance = size * font.leading;
  return {
    lines,
    lineWidths,
    size,
    advance,
    capHeight,
    descent,
    width: lineWidths.length ? Math.max(...lineWidths) : 0,
    height: lines.length ? capHeight + (lines.length - 1) * advance + descent : 0,
    font,
    truncated,
  };
}

export interface FitOptions {
  font: FontStyle;
  maxWidth: number;
  maxHeight: number;
  maxLines: number;
  /** Largest size to try, before the font's own scale factor. */
  maxSize: number;
  minSize: number;
  balance?: boolean;
}

/** Largest size at which the text fits the box without splitting a word. Falls back to truncating at the minimum size. */
export function fitText(ctx: Ctx, text: string, opts: FitOptions): TextLayout {
  let size = opts.maxSize;
  while (size >= opts.minSize) {
    const layout = layoutText(ctx, text, { font: opts.font, size, maxWidth: opts.maxWidth, balance: opts.balance });
    const widest = Math.max(0, ...layout.lines.flat().map((w) => w.width));
    if (layout.lines.length <= opts.maxLines && layout.height <= opts.maxHeight && widest <= opts.maxWidth) return layout;
    size = Math.floor(size * 0.955);
  }
  return layoutText(ctx, text, { font: opts.font, size: opts.minSize, maxWidth: opts.maxWidth, maxLines: opts.maxLines, balance: opts.balance });
}

export interface DrawTextOptions {
  color: string;
  accentColor?: string;
  align?: "left" | "center" | "right";
  /** Width of the column the block is aligned within; defaults to the layout width. */
  boxWidth?: number;
  alpha?: number;
  /** Soft shadow for text over photos. */
  shadow?: { color: string; blur: number; offsetY?: number };
  /** Draws only the first n rows (for line-by-line reveals). */
  rows?: number;
  /** Per-row vertical offset and opacity for animated reveals. */
  rowTransform?: (row: number) => { dy?: number; alpha?: number };
}

/** Draws a laid-out block with its top-left corner at (x, y). Returns the block height. */
export function drawText(ctx: Ctx, layout: TextLayout, x: number, y: number, opts: DrawTextOptions): number {
  const { font, size } = layout;
  ctx.save();
  applyFont(ctx, font, size);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  const space = ctx.measureText("a a").width - ctx.measureText("aa").width;
  const box = opts.boxWidth ?? layout.width;
  const baseAlpha = (opts.alpha ?? 1) * ctx.globalAlpha;
  if (opts.shadow) {
    ctx.shadowColor = opts.shadow.color;
    ctx.shadowBlur = opts.shadow.blur;
    ctx.shadowOffsetY = opts.shadow.offsetY ?? 0;
  }
  const rows = Math.min(layout.lines.length, opts.rows ?? layout.lines.length);
  for (let i = 0; i < rows; i++) {
    const t = opts.rowTransform?.(i) ?? {};
    const alpha = baseAlpha * (t.alpha ?? 1);
    if (alpha <= 0.003) continue;
    ctx.globalAlpha = alpha;
    const w = layout.lineWidths[i];
    let cx = x + (opts.align === "center" ? (box - w) / 2 : opts.align === "right" ? box - w : 0);
    const baseline = y + layout.capHeight + i * layout.advance + (t.dy ?? 0);
    for (const word of layout.lines[i]) {
      ctx.fillStyle = word.accent && opts.accentColor ? opts.accentColor : opts.color;
      ctx.fillText(word.text, cx, baseline);
      cx += word.width + space;
    }
  }
  ctx.restore();
  return layout.height;
}

/** One-line label measured and drawn in a single call. Returns its width. */
export function label(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  opts: { font: FontStyle; size: number; color: string; align?: "left" | "center" | "right"; alpha?: number; maxWidth?: number },
): { width: number; height: number } {
  const layout = layoutText(ctx, text, { font: opts.font, size: opts.size, maxWidth: opts.maxWidth ?? 10_000, maxLines: 1 });
  const dx = opts.align === "center" ? -layout.width / 2 : opts.align === "right" ? -layout.width : 0;
  drawText(ctx, layout, x + dx, y, { color: opts.color, alpha: opts.alpha });
  return { width: layout.width, height: layout.capHeight };
}

// ───────────────────────────── Shapes ─────────────────────────────

export function roundRect(ctx: Ctx, r: Rect, radius: number | [number, number, number, number]): void {
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, radius);
}

export function fillRoundRect(ctx: Ctx, r: Rect, radius: number | [number, number, number, number], fill: string | CanvasGradient): void {
  roundRect(ctx, r, radius);
  ctx.fillStyle = fill;
  ctx.fill();
}

export function withAlpha(ctx: Ctx, alpha: number, fn: () => void): void {
  if (alpha <= 0.003) return;
  ctx.save();
  ctx.globalAlpha = ctx.globalAlpha * Math.min(1, alpha);
  fn();
  ctx.restore();
}

export function withShadow(ctx: Ctx, shadow: { color: string; blur: number; offsetY?: number; offsetX?: number }, fn: () => void): void {
  ctx.save();
  ctx.shadowColor = shadow.color;
  ctx.shadowBlur = shadow.blur;
  ctx.shadowOffsetX = shadow.offsetX ?? 0;
  ctx.shadowOffsetY = shadow.offsetY ?? 0;
  fn();
  ctx.restore();
}

export function withClip(ctx: Ctx, r: Rect, radius: number | [number, number, number, number], fn: () => void): void {
  ctx.save();
  roundRect(ctx, r, radius);
  ctx.clip();
  fn();
  ctx.restore();
}

/**
 * Fade of one colour from an edge. Full strength is held for the `hold` share
 * of the reach (behind text), then eases out smoothly so no band is visible.
 */
export function scrim(
  ctx: Ctx,
  r: Rect,
  opts: { from: "top" | "bottom" | "left" | "right"; color: string; strength: number; reach?: number; hold?: number },
): void {
  const reach = opts.reach ?? 1;
  const hold = Math.max(0, Math.min(0.95, opts.hold ?? 0));
  let g: CanvasGradient;
  if (opts.from === "bottom") g = ctx.createLinearGradient(0, r.y + r.h, 0, r.y + r.h * (1 - reach));
  else if (opts.from === "top") g = ctx.createLinearGradient(0, r.y, 0, r.y + r.h * reach);
  else if (opts.from === "left") g = ctx.createLinearGradient(r.x, 0, r.x + r.w * reach, 0);
  else g = ctx.createLinearGradient(r.x + r.w, 0, r.x + r.w * (1 - reach), 0);
  const steps = 14;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const f = t <= hold ? 0 : (t - hold) / (1 - hold);
    // Smootherstep falloff: flat at both ends, so the gradient has no visible start or end.
    const eased = 1 - f * f * f * (f * (f * 6 - 15) + 10);
    g.addColorStop(t, rgba(opts.color, opts.strength * eased));
  }
  ctx.fillStyle = g;
  ctx.fillRect(r.x, r.y, r.w, r.h);
}

// ───────────────────────────── Images ─────────────────────────────

export interface CoverOptions {
  /** Point of interest (0-1) kept in view when cropping. */
  focus?: { x: number; y: number };
  /** 1 = exactly covers the rect; larger zooms in. */
  zoom?: number;
  /** Pan as a fraction of the available slack (-1..1). */
  panX?: number;
  panY?: number;
  radius?: number | [number, number, number, number];
}

/** Draws an image so it fills the rect (like CSS object-fit: cover) around its focal point. */
export function cover(ctx: Ctx, img: Drawable, r: Rect, opts: CoverOptions = {}): void {
  const iw = img.width;
  const ih = img.height;
  if (!iw || !ih) return;
  const zoom = Math.max(1, opts.zoom ?? 1);
  const scale = Math.max(r.w / iw, r.h / ih) * zoom;
  const dw = iw * scale;
  const dh = ih * scale;
  const fx = opts.focus?.x ?? 0.5;
  const fy = opts.focus?.y ?? 0.5;
  const slackX = dw - r.w;
  const slackY = dh - r.h;
  // Centre the focal point, then clamp so the image always covers the rect.
  let ox = Math.min(slackX, Math.max(0, fx * dw - r.w / 2));
  let oy = Math.min(slackY, Math.max(0, fy * dh - r.h / 2));
  ox = Math.min(slackX, Math.max(0, ox + ((opts.panX ?? 0) * slackX) / 2));
  oy = Math.min(slackY, Math.max(0, oy + ((opts.panY ?? 0) * slackY) / 2));
  ctx.save();
  if (opts.radius !== undefined) roundRect(ctx, r, opts.radius);
  else {
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
  }
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, r.x - ox, r.y - oy, dw, dh);
  ctx.restore();
}

/** Draws an image fully inside the rect (object-fit: contain), centred or left aligned. */
export function contain(ctx: Ctx, img: Drawable, r: Rect, align: "center" | "left" = "center"): Rect {
  const scale = Math.min(r.w / img.width, r.h / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  const x = align === "left" ? r.x : r.x + (r.w - w) / 2;
  const y = r.y + (r.h - h) / 2;
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, x, y, w, h);
  ctx.restore();
  return { x, y, w, h };
}

/**
 * Decodes a photo for rendering: applies EXIF rotation, converts to sRGB and
 * scales it down to what the canvas needs (with headroom for zoom moves).
 */
export async function loadPhoto(data: Buffer, targetW: number, targetH: number, headroom = 1.35): Promise<Image> {
  const maxW = Math.ceil(targetW * headroom);
  const maxH = Math.ceil(targetH * headroom);
  const out = await sharp(data, { failOn: "none" })
    .rotate()
    .resize({ width: maxW, height: maxH, fit: "outside", withoutEnlargement: true })
    .toColourspace("srgb")
    .jpeg({ quality: 93, chromaSubsampling: "4:4:4" })
    .toBuffer();
  return loadImage(out);
}

/** A heavily blurred, slightly darkened copy of a photo for backdrops. */
export async function loadBlurred(data: Buffer, targetW: number, targetH: number, sigma = 28): Promise<Image> {
  const out = await sharp(data, { failOn: "none" })
    .rotate()
    .resize({ width: Math.ceil(targetW / 4), height: Math.ceil(targetH / 4), fit: "cover" })
    .blur(Math.max(1, sigma / 4))
    .modulate({ brightness: 0.9, saturation: 1.1 })
    .jpeg({ quality: 85 })
    .toBuffer();
  return loadImage(out);
}

/** Logos keep transparency; trims surrounding empty space so they sit tight in layouts. */
export async function loadLogo(data: Buffer, maxSize = 600): Promise<Image | null> {
  try {
    const out = await sharp(data, { failOn: "none", density: 300 })
      .rotate()
      .trim({ threshold: 12 })
      .resize({ width: maxSize, height: maxSize, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
    return await loadImage(out);
  } catch {
    return null;
  }
}

// ───────────────────────────── Icons ─────────────────────────────

/** Minimal icon set as 24x24 SVG path data (stroke icons drawn with round joins). */
const ICONS = {
  check: "M4.5 12.5l5 5L19.5 7",
  arrowRight: "M4 12h15M13 6l6 6-6 6",
  phone:
    "M6.6 3.5h3l1.6 4.2-2.1 1.6a12.5 12.5 0 0 0 5.6 5.6l1.6-2.1 4.2 1.6v3a2 2 0 0 1-2.2 2A17.5 17.5 0 0 1 4.6 5.7a2 2 0 0 1 2-2.2z",
  pin: "M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11zM12 12.2a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6z",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5.2l3.4 2",
  shield: "M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V6L12 3zM8.6 12.2l2.4 2.4 4.6-4.8",
  bolt: "M13 2.5L5 13.5h6l-1 8 8-11h-6l1-8z",
  calendar: "M5 6h14v14H5zM5 10h14M9 3.5v4M15 3.5v4",
  camera: "M4 8h3.2l1.6-2.5h6.4L16.8 8H20v11H4zM12 16.5a3.3 3.3 0 1 0 0-6.6 3.3 3.3 0 0 0 0 6.6z",
} as const;

export type IconName = keyof typeof ICONS;

export function icon(ctx: Ctx, name: IconName, x: number, y: number, size: number, color: string, weight = 2.1): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = color;
  ctx.lineWidth = weight;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(new Path2D(ICONS[name]));
  ctx.restore();
}

const STAR = "M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.5l-5.9 3.1 1.2-6.5L2.5 9.5l6.6-.9z";

/** Row of five stars filled to `rating` (supports halves). Returns the row width. */
export function stars(ctx: Ctx, x: number, y: number, size: number, rating: number, color: string, empty: string): number {
  const gap = size * 0.14;
  const path = new Path2D(STAR);
  for (let i = 0; i < 5; i++) {
    const fill = Math.max(0, Math.min(1, rating - i));
    const sx = x + i * (size + gap);
    ctx.save();
    ctx.translate(sx, y);
    ctx.scale(size / 24, size / 24);
    ctx.fillStyle = empty;
    ctx.fill(path);
    if (fill > 0) {
      ctx.beginPath();
      ctx.rect(0, 0, 24 * fill, 24);
      ctx.clip();
      ctx.fillStyle = color;
      ctx.fill(path);
    }
    ctx.restore();
  }
  return size * 5 + gap * 4;
}

/** Large typographic opening quotation mark, drawn as two filled shapes so it works with every font. */
export function quoteMark(ctx: Ctx, x: number, y: number, size: number, color: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 48, size / 48);
  ctx.fillStyle = color;
  ctx.fill(new Path2D("M4 40V24C4 13 10 6 20 4l2 5c-5 2-8 5-8 10h8v21H4zm24 0V24c0-11 6-18 16-20l2 5c-5 2-8 5-8 10h8v21H28z"));
  ctx.restore();
}
