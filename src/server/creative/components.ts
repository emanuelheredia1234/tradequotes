import "server-only";
import { darken, rgba } from "@/lib/color";
import {
  contain,
  cover,
  drawText,
  fillRoundRect,
  fitText,
  icon,
  layoutText,
  roundRect,
  stars,
  withShadow,
  type IconName,
  type Rect,
} from "./draw";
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
