import "server-only";
import { rgba } from "@/lib/color";
import { drawText, layoutText, scrim, type Rect } from "../draw";
import { brandMark, copyColumn, drawStack, featureStack, fitUnderPhoto, photoFill, shapeOf, stackHeight, storyBand, storyBandRoom, toneOn, type Block } from "../components";
import type { ImageTemplate, Scene } from "../types";

const MAX_ITEMS = 4;
/** Sizes the list text is tried at, in `u`. The smallest is still comfortable to read on a phone. */
const LIST_SIZES = [4.1, 3.7, 3.3, 2.9, 2.6];

/**
 * The numbered list: a filled disc with the number, the item beside it, a
 * hairline between rows. Items wrap rather than shrink individually, so every
 * row is set in the same size.
 */
function listBlock(scene: Scene, items: string[], opts: { x: number; width: number; size: number }): Block | null {
  const { ctx, palette, fonts } = scene;
  if (!items.length) return null;
  const tone = toneOn(scene, "paper");
  const { size } = opts;
  const disc = size * 2.15;
  const textX = opts.x + disc + size * 0.95;
  const rowGap = size * 1.5;
  // Same choice as the badge on paper: the brand colour when it stands out there, the dark neutral when it does not.
  const discFill = tone.badge === "primary" ? palette.primary : palette.ink;
  const discText = tone.badge === "primary" ? palette.onPrimary : "#ffffff";
  const numeral = { ...fonts.bodyBold, weight: 800, tracking: 0 };
  const rows = items.map((item, i) => {
    const text = layoutText(ctx, item, { font: fonts.bodyBold, size, maxWidth: opts.x + opts.width - textX, maxLines: 3 });
    const number = layoutText(ctx, String(i + 1), { font: numeral, size: size * 1.02, maxWidth: disc, maxLines: 1 });
    return { text, number, height: Math.max(disc, text.height) };
  });
  return {
    gap: size * 1.5,
    height: rows.reduce((sum, row) => sum + row.height, 0) + rowGap * (rows.length - 1),
    draw: (y) => {
      let top = y;
      rows.forEach((row, i) => {
        if (i) {
          ctx.fillStyle = rgba(palette.ink, 0.12);
          ctx.fillRect(opts.x, top - rowGap / 2 - 1, opts.width, 2);
        }
        const cy = top + row.height / 2;
        ctx.beginPath();
        ctx.arc(opts.x + disc / 2, cy, disc / 2, 0, Math.PI * 2);
        ctx.fillStyle = discFill;
        ctx.fill();
        drawText(ctx, row.number, opts.x + (disc - row.number.width) / 2, cy - row.number.capHeight / 2, { color: discText });
        drawText(ctx, row.text, textX, cy - (row.text.height - row.text.descent) / 2, { color: tone.text });
        top += row.height + rowGap;
      });
    },
  };
}

/** Headline, sub-head, the list, button and licence line for a column of the given size. */
function contentBlocks(scene: Scene, x: number, width: number, room: number, headlineSize: number): Block[] {
  const { u, spec } = scene;
  const items = spec.bullets.filter((item) => item.trim()).slice(0, MAX_ITEMS);
  return featureStack(scene, {
    x,
    width,
    room,
    tone: toneOn(scene, "paper"),
    headlineSize,
    sizes: LIST_SIZES.map((size) => size * u),
    feature: (size) => listBlock(scene, items, { x, width, size }),
  });
}

/** Keeps the white brand mark readable over a bright sky or ceiling. */
function topScrim(scene: Scene, width: number): void {
  scrim(scene.ctx, { x: 0, y: 0, w: width, h: scene.H * 0.26 }, { from: "top", color: scene.palette.ink, strength: 0.5 });
}

/**
 * A band of photo across the top, the list on paper below. The list is the
 * message here, so the photo takes only the height the copy leaves, within
 * limits.
 */
function drawStacked(scene: Scene): void {
  const { ctx, W, H, u, safe, palette } = scene;
  const tall = H / W > 1.2;
  const share = tall ? { min: 0.24, max: 0.6 } : { min: 0.2, max: 0.52 };
  const pad = u * 5.4;
  const bottom = safe.y + safe.h;
  const { blocks, floor } = fitUnderPhoto(scene, H * share.min, pad, (room) => contentBlocks(scene, safe.x, safe.w, room, u * (tall ? 10.2 : 9)));
  const needed = pad + stackHeight(blocks) + (H - bottom);
  const seam = Math.max(floor, Math.min(H * share.max, H - needed));

  photoFill(scene, 0, { x: 0, y: 0, w: W, h: seam });
  topScrim(scene, W);
  ctx.fillStyle = palette.paper;
  ctx.fillRect(0, seam, W, H - seam);
  ctx.fillStyle = palette.accent;
  ctx.fillRect(0, seam, W, u * 0.9);
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: safe.w });
  const room = bottom - seam - pad;
  drawStack(blocks, seam + pad + (room - stackHeight(blocks)) / 2);
}

/** 16:9: photo with the brand mark on the left, the list on paper on the right. */
function drawSideBySide(scene: Scene): void {
  const { ctx, W, H, u, safe, palette } = scene;
  const seam = W * 0.42;
  const x = seam + u * 6.4;
  const blocks = contentBlocks(scene, x, safe.x + safe.w - x, safe.h - u * 2, u * 9.6);
  ctx.fillStyle = palette.paper;
  ctx.fillRect(0, 0, W, H);
  photoFill(scene, 0, { x: 0, y: 0, w: seam, h: H });
  topScrim(scene, seam);
  ctx.fillStyle = palette.accent;
  ctx.fillRect(seam, 0, u * 0.9, H);
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: seam - safe.x - u * 4 });
  drawStack(blocks, safe.y + (safe.h - stackHeight(blocks)) / 2);
}

/**
 * Educational list ("3 signs you need a new roof"): headline, up to four of
 * the spec's bullets as a numbered list on paper, a photo of the work and the
 * button. Without bullets it is simply a headline on paper under the photo.
 */
export const checklistTemplate: ImageTemplate = {
  id: "checklist",
  photoCount: 1,
  draw(scene) {
    const shape = shapeOf(scene);
    if (shape === "wide") {
      drawSideBySide(scene);
    } else if (shape === "story") {
      const column: Rect = copyColumn(scene);
      storyBand(scene, contentBlocks(scene, column.x, column.w, storyBandRoom(scene), scene.u * 9));
    } else {
      drawStacked(scene);
    }
  },
};
