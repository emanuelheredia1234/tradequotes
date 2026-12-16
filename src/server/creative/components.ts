import "server-only";
import { contrast, darken, ensureContrast, lighten, rgba } from "@/lib/color";
import {
  contain,
  cover,
  drawText,
  fillRoundRect,
  fitText,
  icon,
  layoutText,
  roundRect,
  scrim,
  stars,
  withClip,
  withShadow,
  type IconName,
  type Rect,
  type TextLayout,
} from "./draw";
import { storyLowerRight } from "./scene";
import type { Scene } from "./types";

/** Runs `fn` with an opacity, offset and scale applied; the building block for all animation. */
export function animated(
  scene: Scene,
  t: { alpha?: number; dx?: number; dy?: number; scale?: number; origin?: { x: number; y: number } },
  fn: () => void,
): void {
  const alpha = t.alpha ?? 1;
  if (alpha <= 0.003) return;
  const { ctx } = scene;
  ctx.save();
  ctx.globalAlpha *= Math.min(1, alpha);
  if (t.dx || t.dy) ctx.translate(t.dx ?? 0, t.dy ?? 0);
  if (t.scale !== undefined && t.scale !== 1) {
    const o = t.origin ?? { x: scene.W / 2, y: scene.H / 2 };
    ctx.translate(o.x, o.y);
    ctx.scale(t.scale, t.scale);
    ctx.translate(-o.x, -o.y);
  }
  fn();
  ctx.restore();
}

export type ButtonStyle = "accent" | "primary" | "light" | "dark";

export interface ButtonOptions {
  /** Left edge, or centre when `align` is "center". */
  x: number;
  y: number;
  height?: number;
  maxWidth?: number;
  style?: ButtonStyle;
  align?: "left" | "center";
  arrow?: boolean;
}

/** Pill call-to-action button with an arrow badge. Returns the area it occupies. */
export function ctaButton(scene: Scene, text: string, opts: ButtonOptions): Rect {
  const { ctx, u, palette, fonts } = scene;
  const h = opts.height ?? u * 10.4;
  const arrow = opts.arrow !== false;
  const padX = h * 0.44;
  const arrowSize = arrow ? h * 0.62 : 0;
  const gap = arrow ? h * 0.26 : 0;
  const maxText = (opts.maxWidth ?? scene.safe.w) - padX * 2 - arrowSize - gap;
  const layout = fitText(ctx, text, {
    font: fonts.bodyBold,
    maxWidth: maxText,
    maxHeight: h,
    maxLines: 1,
    maxSize: h * 0.4,
    minSize: h * 0.26,
  });
  const w = padX + layout.width + gap + arrowSize + (arrow ? h * 0.19 : padX);
  const x = opts.align === "center" ? opts.x - w / 2 : opts.x;
  const style = opts.style ?? "accent";
  const bg = style === "accent" ? palette.accent : style === "primary" ? palette.primary : style === "light" ? "#ffffff" : palette.ink;
  const fg = style === "accent" ? palette.onAccent : style === "primary" ? palette.onPrimary : style === "light" ? palette.ink : "#ffffff";
  const r: Rect = { x, y: opts.y, w, h };
  withShadow(ctx, { color: rgba("#000000", 0.28), blur: h * 0.3, offsetY: h * 0.1 }, () => fillRoundRect(ctx, r, h / 2, bg));
  drawText(ctx, layout, x + padX, opts.y + (h - layout.capHeight) / 2, { color: fg });
  if (arrow) {
    const cx = x + w - h * 0.19 - arrowSize / 2;
    const cy = opts.y + h / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, arrowSize / 2, 0, Math.PI * 2);
    ctx.fillStyle = style === "light" ? palette.accent : rgba(fg, 0.16);
    ctx.fill();
    const s = arrowSize * 0.52;
    icon(ctx, "arrowRight", cx - s / 2, cy - s / 2, s, style === "light" ? palette.onAccent : fg, 2.6);
  }
  return r;
}

export interface BadgeOptions {
  x: number;
  y: number;
  /** Cap height of the text; the pill is sized around it. */
  size?: number;
  style?: "accent" | "primary" | "light" | "outline" | "dark";
  align?: "left" | "center" | "right";
  icon?: IconName;
}

/** Small uppercase label in a pill, e.g. "FREE ESTIMATES" or "BEFORE". */
export function badge(scene: Scene, text: string, opts: BadgeOptions): Rect {
  const { ctx, u, palette, fonts } = scene;
  const size = opts.size ?? u * 3;
  const layout = layoutText(ctx, text, { font: fonts.label2, size, maxWidth: scene.W, maxLines: 1 });
  const padX = size * 0.82;
  const h = size * 2.05;
  const iconSize = opts.icon ? size * 1.08 : 0;
  const w = layout.width + padX * 2 + (opts.icon ? iconSize + size * 0.36 : 0);
  const x = opts.align === "center" ? opts.x - w / 2 : opts.align === "right" ? opts.x - w : opts.x;
  const style = opts.style ?? "accent";
  const bg =
    style === "accent" ? palette.accent : style === "primary" ? palette.primary : style === "light" ? "#ffffff" : style === "dark" ? rgba("#0b1220", 0.72) : "transparent";
  const fg = style === "accent" ? palette.onAccent : style === "primary" ? palette.onPrimary : style === "light" ? palette.ink : "#ffffff";
  const r: Rect = { x, y: opts.y, w, h };
  if (style === "outline") {
    roundRect(ctx, { x: x + 1.5, y: opts.y + 1.5, w: w - 3, h: h - 3 }, h / 2);
    ctx.strokeStyle = rgba("#ffffff", 0.9);
    ctx.lineWidth = 3;
    ctx.stroke();
  } else {
    fillRoundRect(ctx, r, h / 2, bg);
  }
  let tx = x + padX;
  if (opts.icon) {
    icon(ctx, opts.icon, tx, opts.y + (h - iconSize) / 2, iconSize, fg, 2.6);
    tx += iconSize + size * 0.36;
  }
  drawText(ctx, layout, tx, opts.y + (h - layout.capHeight) / 2, { color: fg });
  return r;
}

export interface BrandMarkOptions {
  x: number;
  y: number;
  /** Height of the logo tile. */
  height?: number;
  /** Colour of the business name. */
  color: string;
  align?: "left" | "center" | "right";
  maxWidth?: number;
  /** Hide the name and show only the logo tile. */
  logoOnly?: boolean;
}

/**
 * Logo tile plus business name. The logo sits on a light tile so any logo
 * (dark, light or transparent) stays legible on photos and coloured panels.
 * Without a logo a monogram tile is drawn instead.
 */
export function brandMark(scene: Scene, opts: BrandMarkOptions): Rect {
  const { ctx, u, palette, fonts, brand, logo } = scene;
  const h = opts.height ?? u * 8.2;
  const maxWidth = opts.maxWidth ?? scene.safe.w;
  const radius = h * 0.24;
  const wordmark = logo ? logo.width / logo.height > 2.4 : false;
  const tileW = logo ? Math.min(maxWidth * 0.62, Math.max(h, (logo.width / logo.height) * h * 0.74 + h * 0.36)) : h;
  const showName = !opts.logoOnly && !wordmark;
  const gap = h * 0.3;
  const nameLayout = showName
    ? fitText(ctx, brand.name, {
        font: fonts.bodyBold,
        maxWidth: Math.max(10, maxWidth - tileW - gap),
        maxHeight: h,
        maxLines: 2,
        maxSize: h * 0.36,
        minSize: h * 0.24,
      })
    : null;
  const total = tileW + (nameLayout ? gap + nameLayout.width : 0);
  const x = opts.align === "center" ? opts.x - total / 2 : opts.align === "right" ? opts.x - total : opts.x;
  const tile: Rect = { x, y: opts.y, w: tileW, h };
  withShadow(ctx, { color: rgba("#000000", 0.22), blur: h * 0.22, offsetY: h * 0.06 }, () =>
    fillRoundRect(ctx, tile, radius, logo ? "#ffffff" : palette.primary),
  );
  if (logo) {
    const pad = h * 0.16;
    contain(ctx, logo, { x: tile.x + pad, y: tile.y + pad, w: tile.w - pad * 2, h: tile.h - pad * 2 });
  } else {
    const initials = brand.name
      .split(/\s+/)
      .filter((w) => /[a-z0-9]/i.test(w[0] ?? ""))
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join("");
    const mono = layoutText(ctx, initials || "•", { font: { ...fonts.bodyBold, weight: 800, tracking: 0 }, size: h * 0.44, maxWidth: h, maxLines: 1 });
    drawText(ctx, mono, tile.x + (h - mono.width) / 2, tile.y + (h - mono.capHeight) / 2, { color: palette.onPrimary });
  }
  if (nameLayout) {
    drawText(ctx, nameLayout, x + tileW + gap, opts.y + (h - nameLayout.height + nameLayout.descent) / 2, {
      color: opts.color,
      shadow: opts.color === "#ffffff" ? { color: rgba("#000000", 0.45), blur: h * 0.2 } : undefined,
    });
  }
  return { x, y: opts.y, w: total, h };
}

/** "★★★★★ 4.9 · 127 reviews". Returns the row width, or 0 when the business has no rating. */
export function ratingRow(scene: Scene, x: number, y: number, size: number, color: string, align: "left" | "center" = "left"): number {
  const { ctx, brand, fonts } = scene;
  if (!brand.rating || brand.rating.value < 4) return 0;
  const text = `${brand.rating.value.toFixed(1)} · ${brand.rating.count} review${brand.rating.count === 1 ? "" : "s"}`;
  const layout = layoutText(ctx, text, { font: fonts.bodyBold, size: size * 0.86, maxWidth: scene.W, maxLines: 1 });
  const starsW = size * 5 + size * 0.14 * 4;
  const total = starsW + size * 0.5 + layout.width;
  const sx = align === "center" ? x - total / 2 : x;
  stars(ctx, sx, y, size, brand.rating.value, "#fbbf24", rgba(color, 0.3));
  drawText(ctx, layout, sx + starsW + size * 0.5, y + (size - layout.capHeight) / 2, { color });
  return total;
}

/** Check-marked trust claims laid out in a wrapping row. Returns the height used. */
export function trustRow(
  scene: Scene,
  items: string[],
  box: { x: number; y: number; w: number },
  opts: { size?: number; color: string; iconColor?: string; align?: "left" | "center"; maxRows?: number },
): number {
  const { ctx, u, fonts } = scene;
  const size = opts.size ?? u * 3.1;
  const gapX = size * 1.25;
  const rowH = size * 1.9;
  const iconSize = size * 1.25;
  const measured = items
    .filter(Boolean)
    .slice(0, 4)
    .map((text) => {
      const layout = layoutText(ctx, text, { font: fonts.bodyBold, size, maxWidth: box.w, maxLines: 1 });
      return { layout, width: iconSize + size * 0.42 + layout.width };
    });
  const rows: (typeof measured)[] = [];
  let row: typeof measured = [];
  let width = 0;
  for (const item of measured) {
    const next = row.length ? width + gapX + item.width : item.width;
    if (row.length && next > box.w) {
      rows.push(row);
      row = [item];
      width = item.width;
    } else {
      row.push(item);
      width = next;
    }
  }
  if (row.length) rows.push(row);
  const shown = rows.slice(0, opts.maxRows ?? 2);
  shown.forEach((r, i) => {
    const total = r.reduce((s, it) => s + it.width, 0) + gapX * (r.length - 1);
    let x = opts.align === "center" ? box.x + (box.w - total) / 2 : box.x;
    const y = box.y + i * rowH;
    for (const item of r) {
      icon(ctx, "check", x, y + (rowH - iconSize) / 2 - size * 0.12, iconSize, opts.iconColor ?? opts.color, 3);
      drawText(ctx, item.layout, x + iconSize + size * 0.42, y + (rowH - item.layout.capHeight) / 2 - size * 0.12, { color: opts.color });
      x += item.width + gapX;
    }
  });
  return shown.length * rowH;
}

/** Photo in a rounded frame with a soft shadow and optional white border. */
export function photoCard(
  scene: Scene,
  index: number,
  r: Rect,
  opts: { radius?: number; border?: number; zoom?: number; panX?: number; panY?: number; shadow?: boolean } = {},
): void {
  const { ctx, photos, palette } = scene;
  const radius = opts.radius ?? scene.u * 2.4;
  const border = opts.border ?? 0;
  const photo = photos.length ? photos[index % photos.length] : null;
  if (opts.shadow !== false) {
    withShadow(ctx, { color: rgba("#000000", 0.3), blur: scene.u * 4, offsetY: scene.u * 1.4 }, () =>
      fillRoundRect(ctx, r, radius, border ? "#ffffff" : palette.ink),
    );
  } else if (border) {
    fillRoundRect(ctx, r, radius, "#ffffff");
  }
  const inner: Rect = { x: r.x + border, y: r.y + border, w: r.w - border * 2, h: r.h - border * 2 };
  if (photo) cover(ctx, photo.image, inner, { focus: photo.focus, zoom: opts.zoom, panX: opts.panX, panY: opts.panY, radius: Math.max(0, radius - border) });
  else fillRoundRect(ctx, inner, Math.max(0, radius - border), darken(palette.primary, 0.35));
}

/** Full-canvas background: the photo at `index`, or a brand-coloured gradient when there are none. */
export function photoBackground(scene: Scene, index: number, opts: { zoom?: number; panX?: number; panY?: number; blurred?: boolean } = {}): void {
  const { ctx, W, H, photos, palette } = scene;
  const photo = photos.length ? photos[index % photos.length] : null;
  if (!photo) {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, palette.primary);
    g.addColorStop(1, darken(palette.primary, 0.45));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    return;
  }
  const image = opts.blurred && photo.blurred ? photo.blurred : photo.image;
  cover(ctx, image, { x: 0, y: 0, w: W, h: H }, { focus: photo.focus, zoom: opts.zoom, panX: opts.panX, panY: opts.panY });
}

/** The quote page address with a small arrow, used where captions cannot carry a clickable link. */
export function urlLine(scene: Scene, x: number, y: number, size: number, color: string, align: "left" | "center" = "left"): number {
  const { ctx, fonts, brand } = scene;
  const layout = layoutText(ctx, brand.displayUrl, { font: fonts.bodyBold, size, maxWidth: scene.safe.w, maxLines: 1 });
  const sx = align === "center" ? x - layout.width / 2 : x;
  drawText(ctx, layout, sx, y, { color });
  return layout.width;
}

/**
 * Small licence line (several states require the licence number in every ad).
 * Draws nothing and returns 0 when the business has none.
 */
export function legalLine(scene: Scene, x: number, y: number, color: string, align: "left" | "center" = "left"): number {
  const { ctx, u, fonts, brand } = scene;
  if (!brand.licenseLine) return 0;
  const layout = layoutText(ctx, brand.licenseLine, { font: fonts.body, size: u * 2.35, maxWidth: scene.safe.w, maxLines: 1 });
  drawText(ctx, layout, align === "center" ? x - layout.width / 2 : x, y, { color: rgba(color, 0.78) });
  return layout.capHeight;
}

/** Height to reserve for `legalLine`, including the gap above it. */
export function legalLineHeight(scene: Scene): number {
  return scene.brand.licenseLine ? scene.u * 4.6 : 0;
}

// ───────────────────── Building blocks shared by the still templates ─────────────────────

/** Coarse layout class. Templates compose each one differently instead of scaling a single layout. */
export type Shape = "vertical" | "story" | "landscape" | "wide";

export function shapeOf(scene: Scene): Shape {
  const ratio = scene.W / scene.H;
  if (ratio < 0.6) return "story";
  if (ratio > 1.5) return "wide";
  return ratio > 1.15 ? "landscape" : "vertical";
}

/**
 * Column that copy may use. On vertical video the lower right of the safe box
 * sits under TikTok's buttons; copy stays left of that strip at every height so
 * a paragraph never has to re-flow half-way down.
 */
export function copyColumn(scene: Scene): Rect {
  const { safe, W, H } = scene;
  if (shapeOf(scene) !== "story") return safe;
  return { ...safe, w: Math.min(safe.w, storyLowerRight(W, H).maxX - safe.x) };
}

export type Surface = "photo" | "primary" | "paper";

/** Colours for copy on one kind of surface, chosen so every brand palette stays readable. */
export interface Tone {
  text: string;
  body: string;
  /** Starred headline words and small icons. */
  accent: string;
  button: ButtonStyle;
  badge: NonNullable<BadgeOptions["style"]>;
  /** Fill of rating stars; gold, darkened where the surface itself is light or yellow. */
  star: string;
  /** Soft shadow behind text, for copy over photos. */
  shadow: boolean;
}

const STAR_GOLD = "#fbbf24";

export function toneOn(scene: Scene, surface: Surface): Tone {
  const { palette } = scene;
  // A filled pill needs to stand out from what it sits on; text contrast alone is not enough.
  const standsOut = (fill: string, on: string) => contrast(fill, on) >= 1.7;
  if (surface === "photo") {
    // Photos carry a dark scrim under the copy; a near-black accent would sink into it.
    const pill = standsOut(palette.accent, "#14181f") ? "accent" : "light";
    return { text: "#ffffff", body: rgba("#ffffff", 0.92), accent: palette.accentOnDark, button: pill, badge: pill, star: STAR_GOLD, shadow: true };
  }
  if (surface === "primary") {
    const accentWorks = standsOut(palette.accent, palette.primary);
    const neutral = palette.onPrimary === "#ffffff" ? "light" : "dark";
    return {
      text: palette.onPrimary,
      body: rgba(palette.onPrimary, 0.86),
      // Headroom above 3:1: templates lay lighter tints of the brand colour behind headlines.
      accent: ensureContrast(palette.accent, palette.primary, 3.6),
      button: accentWorks ? "accent" : neutral,
      badge: accentWorks ? "accent" : neutral,
      star: ensureContrast(STAR_GOLD, palette.primary, 1.9),
      shadow: false,
    };
  }
  const primaryWorks = standsOut(palette.primary, palette.paper);
  return {
    text: palette.ink,
    body: rgba(palette.ink, 0.76),
    accent: palette.accentOnPaper,
    button: standsOut(palette.accent, palette.paper) ? "accent" : primaryWorks ? "primary" : "dark",
    badge: primaryWorks ? "primary" : "dark",
    star: ensureContrast("#f5a50b", palette.paper, 1.9),
    shadow: false,
  };
}

/** One measured element of a vertical stack. `gap` is the space above it and is ignored for the first block. */
export interface Block {
  gap: number;
  height: number;
  draw: (y: number) => void;
}

export function stackHeight(blocks: Block[]): number {
  return blocks.reduce((sum, b, i) => sum + b.height + (i ? b.gap : 0), 0);
}

/** Draws the blocks downwards from `y` and returns the y just below the last one. */
export function drawStack(blocks: Block[], y: number): number {
  let cursor = y;
  blocks.forEach((b, i) => {
    if (i) cursor += b.gap;
    b.draw(cursor);
    cursor += b.height;
  });
  return cursor;
}

/** A laid-out paragraph as a stack block. */
export function textBlock(
  scene: Scene,
  layout: TextLayout,
  opts: { x: number; width: number; gap: number; color: string; accentColor?: string; align?: "left" | "center"; shadow?: boolean },
): Block {
  const { ctx, u } = scene;
  return {
    gap: opts.gap,
    height: layout.height,
    draw: (y) => {
      drawText(ctx, layout, opts.x, y, {
        color: opts.color,
        accentColor: opts.accentColor,
        align: opts.align,
        boxWidth: opts.width,
        shadow: opts.shadow ? { color: rgba("#000000", 0.5), blur: u * 2.2, offsetY: u * 0.3 } : undefined,
      });
    },
  };
}

/**
 * The licence line as a stack block; null when the business has none. A line
 * too long for the column wraps instead of running out of it, because the law
 * wants the whole licence text shown.
 */
export function legalBlock(scene: Scene, opts: { x: number; width: number; color: string; align?: "left" | "center" }): Block | null {
  const { ctx, u, fonts, brand } = scene;
  if (!brand.licenseLine) return null;
  const size = u * 2.35;
  const anchor = opts.align === "center" ? opts.x + opts.width / 2 : opts.x;
  const gap = legalLineHeight(scene) - u * 2.2;
  const single = layoutText(ctx, brand.licenseLine, { font: fonts.body, size, maxWidth: scene.W, maxLines: 1 });
  if (single.width <= opts.width) {
    return {
      gap,
      height: u * 2.2,
      draw: (y) => {
        legalLine(scene, anchor, y, opts.color, opts.align);
      },
    };
  }
  const wrapped = fitText(ctx, brand.licenseLine, { font: fonts.body, maxWidth: opts.width, maxHeight: Infinity, maxLines: 3, maxSize: size, minSize: size * 0.85 });
  return textBlock(scene, wrapped, { x: opts.x, width: opts.width, gap, color: rgba(opts.color, 0.78), align: opts.align });
}

/**
 * Star rating when the business has a good one, otherwise its confirmed trust
 * claims; null when it has neither. Unlike `ratingRow` the stars take the
 * tone's colour, so they stay visible on light brand panels and on paper.
 */
export function proofBlock(scene: Scene, opts: { x: number; width: number; gap: number; tone: Tone; align?: "left" | "center"; maxItems?: number }): Block | null {
  const { ctx, u, brand, fonts } = scene;
  const { tone } = opts;
  const rating = brand.rating;
  if (rating && rating.value >= 4) {
    const size = u * 3.5;
    const text = `${rating.value.toFixed(1)} · ${rating.count} review${rating.count === 1 ? "" : "s"}`;
    const layout = layoutText(ctx, text, { font: fonts.bodyBold, size: size * 0.86, maxWidth: opts.width, maxLines: 1 });
    const starsWidth = size * 5 + size * 0.14 * 4;
    const total = starsWidth + size * 0.5 + layout.width;
    const left = opts.align === "center" ? opts.x + (opts.width - total) / 2 : opts.x;
    return {
      gap: opts.gap,
      height: u * 4.4,
      draw: (y) => {
        const top = y + u * 0.4;
        stars(ctx, left, top, size, rating.value, tone.star, rgba(tone.text, 0.28));
        drawText(ctx, layout, left + starsWidth + size * 0.5, top + (size - layout.capHeight) / 2, { color: tone.text });
      },
    };
  }
  const items = brand.badges.slice(0, opts.maxItems ?? 3);
  if (!items.length) return null;
  return {
    gap: opts.gap,
    height: u * 5.4,
    draw: (y) => {
      trustRow(scene, items, { x: opts.x, y, w: opts.width }, { color: tone.text, iconColor: tone.accent, align: opts.align, maxRows: 1 });
    },
  };
}

/** The call-to-action button as a stack block. */
export function buttonBlock(scene: Scene, opts: { x: number; width: number; height: number; gap: number; tone: Tone; align?: "left" | "center" }): Block {
  const anchor = opts.align === "center" ? opts.x + opts.width / 2 : opts.x;
  return {
    gap: opts.gap,
    height: opts.height,
    draw: (y) => {
      ctaButton(scene, scene.spec.cta, { x: anchor, y, height: opts.height, maxWidth: opts.width, style: opts.tone.button, align: opts.align });
    },
  };
}

export interface CopyOptions {
  x: number;
  width: number;
  /** Height the whole stack must fit in. */
  maxHeight: number;
  tone: Tone;
  align?: "left" | "center";
  /** Largest headline size, before the font's own scale factor. */
  headlineSize: number;
  headlineLines?: number;
  /** Sub-head size; 0 leaves the sub-head out. */
  subSize?: number;
  /** Button height; 0 leaves the button out (for templates that place it themselves). */
  buttonHeight?: number;
  badge?: boolean;
  proof?: boolean;
  legal?: boolean;
}

/**
 * The standard copy stack: badge, headline, sub-head, button, proof row and
 * licence line. The fixed elements are measured first and the headline is
 * fitted into what is left; when that is less than two readable lines the
 * optional elements go, least important first. A sub-head that would have to
 * be cut short is left out rather than ending in an ellipsis.
 */
export function copyBlocks(scene: Scene, opts: CopyOptions): Block[] {
  const { ctx, u, spec, fonts } = scene;
  const { x, width, tone } = opts;
  const align = opts.align ?? "left";
  const anchor = align === "center" ? x + width / 2 : x;
  const subSize = opts.subSize ?? u * 4.1;
  const buttonHeight = opts.buttonHeight ?? u * 10;

  const badgeBlock: Block | null =
    opts.badge !== false && spec.badge
      ? {
          gap: 0,
          height: u * 6.15,
          draw: (y) => {
            badge(scene, spec.badge, { x: anchor, y, style: tone.badge, align });
          },
        }
      : null;
  const subLayout =
    subSize > 0 && spec.subhead
      ? fitText(ctx, spec.subhead, { font: fonts.body, maxWidth: width, maxHeight: Infinity, maxLines: 5, maxSize: subSize, minSize: subSize * 0.84 })
      : null;
  const subBlock =
    subLayout && !subLayout.truncated ? textBlock(scene, subLayout, { x, width, gap: u * 3.2, color: tone.body, align, shadow: tone.shadow }) : null;
  const button = buttonHeight > 0 ? buttonBlock(scene, { x, width, height: buttonHeight, gap: u * 4.4, tone, align }) : null;
  const proof = opts.proof !== false ? proofBlock(scene, { x, width, gap: u * 3.4, tone, align }) : null;
  const legal = opts.legal !== false ? legalBlock(scene, { x, width, color: tone.text, align }) : null;

  // Each step gives up one more optional element.
  const ladder = [
    { badge: true, sub: true, proof: true },
    { badge: true, sub: true, proof: false },
    { badge: false, sub: true, proof: false },
    { badge: false, sub: false, proof: false },
  ];
  const headlineGap = u * 3.4;
  const minHeadline = u * 13;
  const present = (blocks: (Block | null)[]): Block[] => blocks.filter((b): b is Block => b !== null);
  for (const step of ladder) {
    const before = present([step.badge ? badgeBlock : null]);
    const after = present([step.sub ? subBlock : null, button, step.proof ? proof : null, legal]);
    // The first block after the headline always brings its own gap; the headline's gap only counts below a badge.
    const fixed = stackHeight(before) + (before.length ? headlineGap : 0) + after.reduce((sum, b) => sum + b.gap + b.height, 0);
    const room = opts.maxHeight - fixed;
    const last = step === ladder[ladder.length - 1];
    if (room < minHeadline && !last) continue;
    const headline = fitText(ctx, spec.headline, {
      font: fonts.display,
      maxWidth: width,
      maxHeight: Math.max(u * 6, room),
      maxLines: opts.headlineLines ?? 4,
      maxSize: opts.headlineSize,
      minSize: Math.min(opts.headlineSize, u * 5.2),
      balance: true,
    });
    const headlineBlock = textBlock(scene, headline, { x, width, gap: headlineGap, color: tone.text, accentColor: tone.accent, align, shadow: tone.shadow });
    return [...before, headlineBlock, ...after];
  }
  return [];
}

/**
 * Stand-in for a photo when the business has none: a tonal brand-colour field
 * with soft rings, so photo areas still look designed rather than empty.
 */
export function brandFill(scene: Scene, r: Rect, radius: number | [number, number, number, number] = 0): void {
  const { ctx, palette } = scene;
  withClip(ctx, r, radius, () => {
    const g = ctx.createLinearGradient(r.x, r.y, r.x + r.w, r.y + r.h);
    g.addColorStop(0, lighten(palette.primary, 0.06));
    g.addColorStop(1, darken(palette.primary, 0.42));
    ctx.fillStyle = g;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    const reach = Math.max(r.w, r.h);
    ctx.strokeStyle = rgba(palette.onPrimary, 0.07);
    ctx.lineWidth = reach * 0.045;
    for (let i = 1; i <= 4; i++) {
      ctx.beginPath();
      ctx.arc(r.x + r.w * 0.86, r.y + r.h * 0.12, reach * 0.2 * i, 0, Math.PI * 2);
      ctx.stroke();
    }
  });
}

/** Fills a rect with the photo at `index`, or with the brand stand-in when there are no photos. */
export function photoFill(scene: Scene, index: number, r: Rect, opts: { radius?: number | [number, number, number, number]; zoom?: number } = {}): void {
  const { ctx, photos } = scene;
  const photo = photos.length ? photos[index % photos.length] : null;
  if (photo) cover(ctx, photo.image, r, { focus: photo.focus, zoom: opts.zoom, radius: opts.radius });
  else brandFill(scene, r, opts.radius ?? 0);
}

/**
 * Dark, out-of-focus version of a job photo for layouts whose foreground is a
 * card or a frame. Needs `needsBlur` on the template; without photos it is the
 * brand colour under the same dark wash, so white copy reads on any palette.
 */
export function darkBackdrop(scene: Scene, index: number, wash = 0.74): void {
  const { ctx, W, H, palette } = scene;
  photoBackground(scene, index, { blurred: true, zoom: 1.08 });
  ctx.fillStyle = rgba(palette.ink, wash);
  ctx.fillRect(0, 0, W, H);
}

// ───────────────────── Building blocks added with the later still templates ─────────────────────

/**
 * Brand mark for brand-coloured surfaces. `brandMark` paints its monogram tile
 * in the primary colour, which would vanish there, so the tile and its letters
 * trade colours. A real logo keeps its white tile either way.
 */
export function brandMarkOnPrimary(scene: Scene, opts: Omit<BrandMarkOptions, "color">): Rect {
  const { palette } = scene;
  const traded: Scene = { ...scene, palette: { ...palette, primary: palette.onPrimary, onPrimary: palette.primary } };
  return brandMark(traded, { ...opts, color: palette.onPrimary });
}

/**
 * Dark fade from the top edge, held at full strength down to the foot of the
 * brand mark, so a white mark reads over a bright sky or ceiling (the mark sits
 * well down the canvas on vertical video). The brand-colour stand-in used when
 * there are no photos needs none.
 */
export function markScrim(scene: Scene, width = scene.W): void {
  const { ctx, H, u, safe, palette, photos } = scene;
  if (!photos.length) return;
  const markBottom = safe.y + u * 8.2;
  const reach = Math.max(H * 0.26, markBottom + u * 10);
  scrim(ctx, { x: 0, y: 0, w: width, h: reach }, { from: "top", color: palette.ink, strength: 0.56, hold: markBottom / reach });
}

/** The brand mark at the top of a photo area: white over a photo, in the brand-surface colours over the stand-in. */
export function markOverPhoto(scene: Scene, opts: Omit<BrandMarkOptions, "color">): Rect {
  return scene.photos.length ? brandMark(scene, { ...opts, color: "#ffffff" }) : brandMarkOnPrimary(scene, opts);
}

/**
 * `copyBlocks`, held to its height. A long headline in a narrow column can
 * need more lines than the room `copyBlocks` planned for it; the optional
 * elements then go one at a time, least important first, until the stack fits.
 */
export function copyBlocksWithin(scene: Scene, opts: CopyOptions): Block[] {
  const attempts: Partial<CopyOptions>[] = [{}, { proof: false }, { proof: false, badge: false }, { proof: false, badge: false, subSize: 0 }];
  let blocks: Block[] = [];
  for (const attempt of attempts) {
    blocks = copyBlocks(scene, { ...opts, ...attempt });
    if (stackHeight(blocks) <= opts.maxHeight + 0.5) break;
  }
  return blocks;
}

export interface Chip {
  text: string;
  icon?: IconName;
  fill: string;
  color: string;
  /** Outline colour, for chips that sit on a photo. */
  stroke?: string;
}

/**
 * Pills laid out left to right, wrapping into rows. Chips that do not fit in
 * `maxRows` are left out whole, and so is one too long for the column even
 * at its smallest size, so a list of places or services is shortened rather
 * than cut mid-word. Null when there is nothing to show.
 */
export function chipFlow(scene: Scene, chips: Chip[], opts: { x: number; width: number; gap: number; size?: number; maxRows?: number }): Block | null {
  const { ctx, u, fonts } = scene;
  const size = opts.size ?? u * 2.9;
  const height = size * 2.25;
  const padX = size * 0.95;
  const iconSize = size * 1.2;
  const iconGap = size * 0.4;
  const spacing = size * 0.62;
  const measured = chips
    .filter((chip) => chip.text.trim())
    .map((chip) => {
      const lead = chip.icon ? iconSize + iconGap : 0;
      const layout = fitText(ctx, chip.text, { font: fonts.label2, maxWidth: opts.width - padX * 2 - lead, maxHeight: height, maxLines: 1, maxSize: size, minSize: size * 0.86 });
      return { chip, layout, lead, width: layout.width + padX * 2 + lead };
    })
    .filter((item) => !item.layout.truncated);
  const rows: (typeof measured)[] = [];
  for (const item of measured) {
    const row = rows[rows.length - 1];
    const used = row ? row.reduce((sum, it) => sum + it.width + spacing, 0) : 0;
    if (row && used + item.width <= opts.width) row.push(item);
    else rows.push([item]);
  }
  const shown = rows.slice(0, opts.maxRows ?? 2);
  if (!shown.length) return null;
  return {
    gap: opts.gap,
    height: shown.length * height + (shown.length - 1) * spacing,
    draw: (y) => {
      shown.forEach((row, i) => {
        let x = opts.x;
        const top = y + i * (height + spacing);
        for (const { chip, layout, lead, width } of row) {
          const pill: Rect = { x, y: top, w: width, h: height };
          fillRoundRect(ctx, pill, height / 2, chip.fill);
          if (chip.stroke) {
            roundRect(ctx, { x: pill.x + 1, y: pill.y + 1, w: pill.w - 2, h: pill.h - 2 }, height / 2);
            ctx.strokeStyle = chip.stroke;
            ctx.lineWidth = 2;
            ctx.stroke();
          }
          if (chip.icon) icon(ctx, chip.icon, x + padX, top + (height - iconSize) / 2, iconSize, chip.color, 2.6);
          drawText(ctx, layout, x + padX + lead, top + (height - layout.capHeight) / 2, { color: chip.color });
          x += width + spacing;
        }
      });
    },
  };
}

/**
 * Headline and sub-head, then a template's own feature (a list, a grid of
 * tiles), then the button and the licence line. The feature is tried at each
 * of `sizes`, largest first: the first size that leaves room for the headline
 * and the sub-head wins; failing that, the largest that fits without the
 * sub-head and still lets the headline reach its full size. So the feature
 * gives up size before the ad gives up a line of copy.
 */
export function featureStack(
  scene: Scene,
  opts: { x: number; width: number; room: number; tone: Tone; headlineSize: number; sizes: number[]; feature: (size: number) => Block | null },
): Block[] {
  const { u, spec } = scene;
  const { x, width, tone } = opts;
  const legal = legalBlock(scene, { x, width, color: tone.text });
  const tail = [buttonBlock(scene, { x, width, height: u * 9.2, gap: u * 4.4, tone }), ...(legal ? [legal] : [])];
  const tailHeight = tail.reduce((sum, b) => sum + b.gap + b.height, 0);
  const candidates = opts.sizes.map((size) => {
    const feature = opts.feature(size);
    const maxHeight = opts.room - tailHeight - (feature ? feature.gap + feature.height : 0);
    const head = copyBlocksWithin(scene, { x, width, maxHeight, tone, headlineSize: opts.headlineSize, buttonHeight: 0, badge: false, proof: false, legal: false });
    return {
      blocks: [...head, ...(feature ? [feature] : []), ...tail],
      fits: stackHeight(head) <= maxHeight + 0.5,
      keptSubhead: head.length > 1 || !spec.subhead,
      headlineHeight: head[0]?.height ?? 0,
    };
  });
  const fitting = candidates.filter((c) => c.fits);
  const withSubhead = fitting.find((c) => c.keptSubhead);
  if (withSubhead) return withSubhead.blocks;
  if (!fitting.length) return candidates[candidates.length - 1].blocks;
  // The sub-head is gone at every size: the feature then shrinks until the headline is as large as it gets,
  // otherwise the list or the tiles would end up louder than the headline above them.
  const tallest = Math.max(...fitting.map((c) => c.headlineHeight));
  return (fitting.find((c) => c.headlineHeight >= tallest - 0.5) ?? fitting[0]).blocks;
}

const STORY_BAND_PAD = 4.6;

/** Height a `storyBand` stack may take: the interface-safe box less the brand mark above the band. */
export function storyBandRoom(scene: Scene): number {
  const { u, safe } = scene;
  return safe.h - u * 8.2 - u * 4 - u * STORY_BAND_PAD;
}

/**
 * Vertical video for templates whose copy needs a solid surface: the photo
 * runs edge to edge and a full-width paper band, ending at the bottom of the
 * interface-safe box, carries the stack. Only photo sits under the app's own
 * controls. Returns the band.
 */
export function storyBand(scene: Scene, blocks: Block[], photoIndex = 0): Rect {
  const { ctx, W, H, u, safe, palette } = scene;
  const pad = u * STORY_BAND_PAD;
  const rule = u * 0.8;
  const height = stackHeight(blocks) + pad * 2;
  const band: Rect = { x: 0, y: safe.y + safe.h + pad - height, w: W, h: height };
  photoFill(scene, photoIndex, { x: 0, y: 0, w: W, h: H });
  markScrim(scene);
  ctx.fillStyle = palette.paper;
  ctx.fillRect(band.x, band.y, band.w, band.h);
  ctx.fillStyle = palette.accent;
  ctx.fillRect(0, band.y, W, rule);
  ctx.fillRect(0, band.y + band.h - rule, W, rule);
  markOverPhoto(scene, { x: safe.x, y: safe.y, maxWidth: safe.w });
  drawStack(blocks, band.y + pad);
  return band;
}

/**
 * Builds the stack for a panel that sits under a photo. The photo is promised
 * the height down to `photoFloor`; only when the stack cannot fit below that
 * does the panel rise further, as far as the foot of the brand mark, so long
 * copy shrinks the photo rather than leaving the canvas. Returns the stack and
 * the highest y its panel may start at.
 */
export function fitUnderPhoto(scene: Scene, photoFloor: number, pad: number, build: (room: number) => Block[]): { blocks: Block[]; floor: number } {
  const { u, safe } = scene;
  const bottom = safe.y + safe.h;
  const preferred = build(bottom - photoFloor - pad);
  if (stackHeight(preferred) <= bottom - photoFloor - pad + 0.5) return { blocks: preferred, floor: photoFloor };
  const floor = Math.min(photoFloor, safe.y + u * 8.2 + u * 3);
  return { blocks: build(bottom - floor - pad), floor };
}
