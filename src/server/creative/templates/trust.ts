import "server-only";
import { rgba } from "@/lib/color";
import { drawText, fillRoundRect, fitText, icon, layoutText, roundRect, stars, withShadow, type IconName, type Rect } from "../draw";
import { copyColumn, drawStack, featureStack, fitUnderPhoto, markOverPhoto, markScrim, photoFill, shapeOf, stackHeight, storyBand, storyBandRoom, toneOn, type Block } from "../components";
import type { ImageTemplate, Scene } from "../types";

const MAX_TILES = 4;
/** Sizes the tile labels are tried at, in `u`. */
const TILE_SIZES = [3.5, 3.1, 2.75];
/** Height of the rating pill in `u`. */
const PILL = 7.4;

/** An icon that suits the wording of a trust claim; the tick is the neutral default. */
export function badgeIcon(text: string): IconName {
  const t = text.toLowerCase();
  if (/licen|insur|bond|certif|warrant|guarant/.test(t)) return "shield";
  if (/local|family|owned|neighbo/.test(t)) return "pin";
  if (/24|same.day|fast|emergency|on.time|prompt/.test(t)) return "clock";
  if (/year|since|experience/.test(t)) return "calendar";
  return "check";
}

/**
 * The contractor's confirmed trust claims as tiles, two to a row; an odd last
 * tile runs the full width. All tiles share one height and one text size. In
 * a column too narrow for two tiles to hold each claim in two lines (vertical
 * video), the tiles stack one to a row instead of breaking "Licensed &
 * Insured" over three.
 */
function tileGrid(scene: Scene, items: string[], opts: { x: number; width: number; size: number }): Block | null {
  const { ctx, palette, fonts } = scene;
  if (!items.length) return null;
  const tone = toneOn(scene, "paper");
  const { size } = opts;
  const gap = size * 0.6;
  const pad = size * 0.72;
  const disc = size * 2.05;
  const discGap = size * 0.6;
  const arrange = (columns: number) => {
    const tileWidth = (opts.width - gap * (columns - 1)) / columns;
    const spans = (i: number) => (columns === 2 && i === items.length - 1 && i % 2 === 0 ? opts.width : tileWidth);
    const labels = items.map((item, i) =>
      fitText(ctx, item, { font: fonts.bodyBold, maxWidth: spans(i) - pad * 2 - disc - discGap, maxHeight: Infinity, maxLines: 3, maxSize: size, minSize: size * 0.86 }),
    );
    return { columns, tileWidth, spans, labels };
  };
  const paired = items.length > 1 ? arrange(2) : null;
  const { columns, tileWidth, spans, labels } = paired && paired.labels.every((l) => l.lines.length <= 2 && !l.truncated) ? paired : arrange(1);
  const tileHeight = Math.max(disc, ...labels.map((l) => l.height)) + pad * 2;
  const rows = Math.ceil(items.length / columns);
  const discFill = tone.badge === "primary" ? palette.primary : palette.ink;
  const discInk = tone.badge === "primary" ? palette.onPrimary : "#ffffff";
  return {
    gap: size * 1.25,
    height: rows * tileHeight + (rows - 1) * gap,
    draw: (y) => {
      items.forEach((item, i) => {
        const tile: Rect = { x: opts.x + (i % columns) * (tileWidth + gap), y: y + Math.floor(i / columns) * (tileHeight + gap), w: spans(i), h: tileHeight };
        withShadow(ctx, { color: rgba(palette.ink, 0.1), blur: size * 1.4, offsetY: size * 0.3 }, () => fillRoundRect(ctx, tile, size * 0.8, "#ffffff"));
        // A hairline keeps the tile's edge when the paper itself is white.
        roundRect(ctx, { x: tile.x + 0.5, y: tile.y + 0.5, w: tile.w - 1, h: tile.h - 1 }, size * 0.8);
        ctx.strokeStyle = rgba(palette.ink, 0.1);
        ctx.lineWidth = 1;
        ctx.stroke();
        const cy = tile.y + tile.h / 2;
        ctx.beginPath();
        ctx.arc(tile.x + pad + disc / 2, cy, disc / 2, 0, Math.PI * 2);
        ctx.fillStyle = discFill;
        ctx.fill();
        const glyph = disc * 0.58;
        icon(ctx, badgeIcon(item), tile.x + pad + (disc - glyph) / 2, cy - glyph / 2, glyph, discInk, 2.4);
        const label = labels[i];
        drawText(ctx, label, tile.x + pad + disc + discGap, cy - (label.height - label.descent) / 2, { color: "#0b1220" });
      });
    },
  };
}

const hasRating = (scene: Scene) => Boolean(scene.brand.rating && scene.brand.rating.value >= 4);

/** The star rating in a white pill, left edge at `x`, centred on `cy`. Draws nothing without a good rating. */
function ratingPill(scene: Scene, x: number, cy: number): void {
  const { ctx, u, fonts } = scene;
  const rating = scene.brand.rating;
  if (!rating || rating.value < 4) return;
  const height = u * PILL;
  const starSize = u * 3.3;
  const starsWidth = starSize * 5 + starSize * 0.14 * 4;
  const text = layoutText(ctx, `${rating.value.toFixed(1)} · ${rating.count} review${rating.count === 1 ? "" : "s"}`, {
    font: fonts.bodyBold,
    size: u * 2.9,
    maxWidth: scene.W,
    maxLines: 1,
  });
  const padX = u * 2.6;
  const pill: Rect = { x, y: cy - height / 2, w: padX * 2 + starsWidth + u * 1.6 + text.width, h: height };
  withShadow(ctx, { color: rgba("#000000", 0.28), blur: u * 2.4, offsetY: u * 0.6 }, () => fillRoundRect(ctx, pill, height / 2, "#ffffff"));
  stars(ctx, pill.x + padX, cy - starSize / 2, starSize, rating.value, "#f5a50b", "rgba(11,18,32,0.16)");
  drawText(ctx, text, pill.x + padX + starsWidth + u * 1.6, cy - text.capHeight / 2, { color: "#0b1220" });
}

/** Headline, sub-head, the tiles, button and licence line for a column of the given size. */
function contentBlocks(scene: Scene, x: number, width: number, room: number, headlineSize: number): Block[] {
  const { u, brand } = scene;
  const items = brand.badges.filter((item) => item.trim()).slice(0, MAX_TILES);
  return featureStack(scene, {
    x,
    width,
    room,
    tone: toneOn(scene, "paper"),
    headlineSize,
    sizes: TILE_SIZES.map((size) => size * u),
    feature: (size) => tileGrid(scene, items, { x, width, size }),
  });
}

/**
 * The photo fills the top; a paper sheet with rounded shoulders rises over it
 * and carries the proof. The rating pill sits across the sheet's edge, so it
 * costs the copy no height.
 */
function drawStacked(scene: Scene): void {
  const { ctx, W, H, u, safe, palette } = scene;
  const tall = H / W > 1.2;
  const share = tall ? { min: 0.32, max: 0.6 } : { min: 0.26, max: 0.52 };
  const radius = u * 4.4;
  const padTop = u * 5.2 + (hasRating(scene) ? (u * PILL) / 2 : 0);
  const bottom = safe.y + safe.h;
  const { blocks, floor } = fitUnderPhoto(scene, H * share.min, padTop, (room) => contentBlocks(scene, safe.x, safe.w, room, u * (tall ? 9.8 : 8.6)));
  const needed = padTop + stackHeight(blocks) + (H - bottom);
  const sheetTop = Math.max(floor, Math.min(H * share.max, H - needed));

  photoFill(scene, 0, { x: 0, y: 0, w: W, h: sheetTop + radius });
  markScrim(scene);
  withShadow(ctx, { color: rgba("#000000", 0.28), blur: u * 4, offsetY: -u * 0.8 }, () =>
    fillRoundRect(ctx, { x: 0, y: sheetTop, w: W, h: H - sheetTop }, [radius, radius, 0, 0], palette.paper),
  );
  markOverPhoto(scene, { x: safe.x, y: safe.y, maxWidth: safe.w });
  ratingPill(scene, safe.x, sheetTop);
  const room = bottom - sheetTop - padTop;
  drawStack(blocks, sheetTop + padTop + (room - stackHeight(blocks)) / 2);
}

/** 16:9: photo with the brand mark and rating on the left, the proof on paper on the right. */
function drawSideBySide(scene: Scene): void {
  const { ctx, W, H, u, safe, palette } = scene;
  const seam = W * 0.46;
  const radius = u * 4.4;
  const x = seam + u * 6.4;
  const blocks = contentBlocks(scene, x, safe.x + safe.w - x, safe.h - u * 2, u * 9.6);
  photoFill(scene, 0, { x: 0, y: 0, w: seam + radius, h: H });
  markScrim(scene, seam);
  withShadow(ctx, { color: rgba("#000000", 0.28), blur: u * 4, offsetX: -u * 0.8 }, () =>
    fillRoundRect(ctx, { x: seam, y: 0, w: W - seam, h: H }, [radius, 0, 0, radius], palette.paper),
  );
  markOverPhoto(scene, { x: safe.x, y: safe.y, maxWidth: seam - safe.x - u * 4 });
  ratingPill(scene, safe.x, safe.y + safe.h - (u * PILL) / 2);
  drawStack(blocks, safe.y + (safe.h - stackHeight(blocks)) / 2);
}

/** Vertical video: the proof on a paper band, the rating pill across the band's top edge. */
function drawStory(scene: Scene): void {
  const { u } = scene;
  const column = copyColumn(scene);
  // Half the pill hangs above the band and half below its edge; both halves come out of the room for copy.
  const pill = hasRating(scene) ? u * PILL : 0;
  const blocks = contentBlocks(scene, column.x, column.w, storyBandRoom(scene) - pill, u * 9);
  const clearance: Block = { gap: 0, height: pill / 2 - u * 1.2, draw: () => {} };
  const band = storyBand(scene, pill ? [clearance, { ...blocks[0], gap: 0 }, ...blocks.slice(1)] : blocks);
  ratingPill(scene, column.x, band.y);
}

/**
 * Why this contractor: the confirmed badges as a tidy grid, the star rating
 * when there is a good one, the licence line, a photo of the work, headline
 * and button. Every claim comes from the brand; a business with no badges and
 * no rating simply gets the photo, headline and button.
 */
export const trustTemplate: ImageTemplate = {
  id: "trust",
  photoCount: 1,
  draw(scene) {
    const shape = shapeOf(scene);
    if (shape === "story") drawStory(scene);
    else if (shape === "wide") drawSideBySide(scene);
    else drawStacked(scene);
  },
};
