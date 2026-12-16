import "server-only";
import type { Rect } from "../draw";
import { brandMark, copyBlocksWithin, copyColumn, drawStack, photoFill, shapeOf, stackHeight, toneOn } from "../components";
import type { ImageTemplate, Scene } from "../types";
import { splitTemplate } from "./split";

const MAX_TILES = 4;

/** Cuts a rect in two along one axis; `share` is the first part's share of the space left after the gap. */
function cut(area: Rect, sideBySide: boolean, share: number, gap: number): [Rect, Rect] {
  if (sideBySide) {
    const w = (area.w - gap) * share;
    return [
      { ...area, w },
      { ...area, x: area.x + w + gap, w: area.w - gap - w },
    ];
  }
  const h = (area.h - gap) * share;
  return [
    { ...area, h },
    { ...area, y: area.y + h + gap, h: area.h - gap - h },
  ];
}

/** Divides a rect into `count` equal parts along one axis. */
function divide(area: Rect, sideBySide: boolean, count: number, gap: number): Rect[] {
  const size = ((sideBySide ? area.w : area.h) - gap * (count - 1)) / count;
  return Array.from({ length: count }, (_, i) => (sideBySide ? { ...area, x: area.x + i * (size + gap), w: size } : { ...area, y: area.y + i * (size + gap), h: size }));
}

/**
 * One lead tile and up to three supporting tiles, with the same gap everywhere.
 * The lead tile takes the long side of the area so that the best photo stays
 * large in every format.
 */
export function tileRects(area: Rect, count: number, gap: number): Rect[] {
  const wide = area.w / area.h >= 1.3;
  if (count <= 1) return [area];
  if (count === 2) return divide(area, wide, 2, gap);
  if (count === 3) {
    const [lead, rest] = cut(area, wide, 0.58, gap);
    return [lead, ...divide(rest, !wide, 2, gap)];
  }
  if (wide) {
    const [lead, rest] = cut(area, true, 0.54, gap);
    const [upper, lower] = cut(rest, false, 0.5, gap);
    return [lead, upper, ...divide(lower, true, 2, gap)];
  }
  const [lead, rest] = cut(area, false, 0.6, gap);
  return [lead, ...divide(rest, true, 3, gap)];
}

/** Every photo once, in the order the planner chose; a photo is never repeated to fill the grid. */
function drawTiles(scene: Scene, area: Rect): void {
  const { u, photos } = scene;
  const rects = tileRects(area, Math.min(photos.length, MAX_TILES), u * 1.6);
  rects.forEach((r, i) => photoFill(scene, i, r, { radius: u * 2.6 }));
}

function fillPaper(scene: Scene): void {
  scene.ctx.fillStyle = scene.palette.paper;
  scene.ctx.fillRect(0, 0, scene.W, scene.H);
}

/**
 * Brand mark, the grid, then the copy, all on paper. The grid is guaranteed a
 * share of the height and takes whatever more the copy leaves.
 */
function drawStacked(scene: Scene): void {
  const { W, H, u, safe, palette } = scene;
  // 4:3 keeps copy in the centre square while photos may use the full width, so the copy is centred under the wider grid.
  const landscape = shapeOf(scene) === "landscape";
  const align = landscape ? "center" : "left";
  const margin = landscape ? safe.y : safe.x;
  const gridTop = safe.y + u * 8.2 + u * 4;
  const gap = u * 4.8;
  const minGrid = H * (H / W > 1.2 ? 0.36 : 0.31);
  const blocks = copyBlocksWithin(scene, {
    x: safe.x,
    width: safe.w,
    maxHeight: safe.y + safe.h - gridTop - minGrid - gap,
    tone: toneOn(scene, "paper"),
    align,
    headlineSize: u * (H / W > 1.2 ? 10.4 : 9.2),
    subSize: u * 3.9,
    buttonHeight: u * 9.4,
  });
  const copyTop = safe.y + safe.h - stackHeight(blocks);
  fillPaper(scene);
  brandMark(scene, { x: landscape ? W / 2 : safe.x, y: safe.y, color: palette.ink, align, maxWidth: safe.w });
  drawTiles(scene, { x: margin, y: gridTop, w: W - margin * 2, h: copyTop - gap - gridTop });
  drawStack(blocks, copyTop);
}

/** 16:9: the grid on the left at full height, mark and copy on the right. */
function drawSideBySide(scene: Scene): void {
  const { u, safe, palette } = scene;
  const grid: Rect = { x: safe.x, y: safe.y, w: safe.w * 0.56, h: safe.h };
  const x = grid.x + grid.w + u * 6;
  const width = safe.x + safe.w - x;
  const blocks = copyBlocksWithin(scene, { x, width, maxHeight: safe.h - u * 8.2 - u * 4, tone: toneOn(scene, "paper"), headlineSize: u * 10.4 });
  fillPaper(scene);
  drawTiles(scene, grid);
  brandMark(scene, { x, y: safe.y, color: palette.ink, maxWidth: width });
  drawStack(blocks, safe.y + safe.h - stackHeight(blocks));
}

/**
 * Vertical video: mark and copy in the interface-safe box, and the grid from
 * there to the bottom edge, where the app's controls may only cover picture.
 */
function drawStory(scene: Scene): void {
  const { W, H, u, safe, palette } = scene;
  const column = copyColumn(scene);
  const top = safe.y + u * 8.2 + u * 4;
  const margin = u * 4.4;
  const blocks = copyBlocksWithin(scene, { x: column.x, width: column.w, maxHeight: safe.y + safe.h - top, tone: toneOn(scene, "paper"), headlineSize: u * 9.6 });
  fillPaper(scene);
  brandMark(scene, { x: safe.x, y: safe.y, color: palette.ink, maxWidth: safe.w });
  const gridTop = drawStack(blocks, top) + u * 5;
  drawTiles(scene, { x: margin, y: gridTop, w: W - margin * 2, h: H - gridTop - margin });
}

/**
 * Several finished jobs at once: up to four photos in a tight grid with the
 * copy on paper beside or below it. A collage needs pictures, so with no
 * photos the split layout carries the same copy instead.
 */
export const collageTemplate: ImageTemplate = {
  id: "collage",
  photoCount: MAX_TILES,
  draw(scene) {
    if (!scene.photos.length) {
      splitTemplate.draw(scene);
      return;
    }
    const shape = shapeOf(scene);
    if (shape === "story") drawStory(scene);
    else if (shape === "wide") drawSideBySide(scene);
    else drawStacked(scene);
  },
};
