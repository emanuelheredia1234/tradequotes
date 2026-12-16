import "server-only";
import { mix } from "@/lib/color";
import type { Rect } from "../draw";
import { brandMarkOnPrimary, copyBlocksWithin, copyColumn, drawStack, photoCard, shapeOf, stackHeight, toneOn, type Block } from "../components";
import type { ImageTemplate, Scene } from "../types";

/** Tilt of the photo card in radians: enough to read as a snapshot, not enough to cost much room. */
const TILT = -0.05;

/**
 * Flat brand colour with two soft discs behind the focal point. The discs are
 * tints of the brand colour itself, so text on top keeps its contrast.
 */
function drawBackdrop(scene: Scene, focus: { x: number; y: number }, radius: number): void {
  const { ctx, W, H, palette } = scene;
  ctx.fillStyle = palette.primary;
  ctx.fillRect(0, 0, W, H);
  for (const [scale, tint] of [
    [1, 0.05],
    [0.7, 0.1],
  ]) {
    ctx.beginPath();
    ctx.arc(focus.x, focus.y, radius * scale, 0, Math.PI * 2);
    ctx.fillStyle = mix(palette.primary, palette.onPrimary, tint);
    ctx.fill();
  }
}

/** The photo as a white-bordered snapshot, tilted, sized so that its turned outline stays inside `slot`. */
function drawSnapshot(scene: Scene, slot: Rect): void {
  const { ctx, u } = scene;
  const sin = Math.abs(Math.sin(TILT));
  const cos = Math.cos(TILT);
  const scale = Math.min(slot.w / (slot.w * cos + slot.h * sin), slot.h / (slot.w * sin + slot.h * cos));
  const w = slot.w * scale;
  const h = slot.h * scale;
  ctx.save();
  ctx.translate(slot.x + slot.w / 2, slot.y + slot.h / 2);
  ctx.rotate(TILT);
  photoCard(scene, 0, { x: -w / 2, y: -h / 2, w, h }, { border: u * 1.1, radius: u * 2.8 });
  ctx.restore();
}

const centre = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/**
 * Text-led poster: the copy takes what it needs at the bottom and the snapshot
 * gets the rest. With plenty of room the snapshot sits under the brand mark at
 * nearly full width; in the squarer formats it moves up beside the mark so the
 * headline can stay large.
 */
function drawStacked(scene: Scene): void {
  const { W, H, u, safe, photos } = scene;
  const tall = H / W > 1.2;
  const brandRow = u * 8.2;
  const gap = u * 5;
  const hasPhoto = photos.length > 0;
  // The snapshot's guaranteed height: a little in the squarer formats, a real share of a 2:3 pin.
  const reserved = H / W > 1.3 ? H * 0.3 : u * 27;
  const blocks = copyBlocksWithin(scene, {
    x: safe.x,
    width: safe.w,
    maxHeight: safe.h - gap - (hasPhoto ? reserved : brandRow),
    tone: toneOn(scene, "primary"),
    headlineSize: u * (tall ? 14.6 : 12.6),
    subSize: u * 4.3,
  });
  const copyHeight = stackHeight(blocks);
  const free = safe.h - copyHeight - gap;

  if (!hasPhoto) {
    // No snapshot: the copy becomes the poster, centred under the mark.
    drawBackdrop(scene, { x: safe.x + safe.w * 0.86, y: safe.y + safe.h * 0.2 }, safe.w * 0.62);
    brandMarkOnPrimary(scene, { x: safe.x, y: safe.y, maxWidth: safe.w });
    drawStack(blocks, safe.y + brandRow + gap + (free - brandRow) / 2);
    return;
  }

  // Under the mark when the snapshot would still be a real picture there; beside the mark it would squeeze the business name.
  const below = free - brandRow - gap * 0.8 >= u * 30;
  let slot: Rect;
  if (below) {
    const h = free - brandRow - gap * 0.8;
    const w = Math.min(safe.w, h * 1.55);
    slot = { x: safe.x + (safe.w - w) / 2, y: safe.y + brandRow + gap * 0.8, w, h };
  } else {
    const w = Math.min(safe.w * 0.6, free * 1.5);
    slot = { x: safe.x + safe.w - w, y: safe.y, w, h: free };
  }
  drawBackdrop(scene, centre(slot), Math.max(slot.w, slot.h) * 0.78);
  brandMarkOnPrimary(scene, { x: safe.x, y: safe.y, maxWidth: below ? safe.w : slot.x - safe.x - u * 4 });
  drawSnapshot(scene, slot);
  drawStack(blocks, safe.y + safe.h - copyHeight);
}

/** 16:9: mark and copy on the left, the snapshot large on the right. */
function drawSideBySide(scene: Scene): void {
  const { u, safe, photos } = scene;
  const brandRow = u * 8.2;
  const width = safe.w * 0.5;
  const slot: Rect = { x: safe.x + safe.w * 0.56, y: safe.y + u * 2, w: safe.w * 0.44, h: safe.h - u * 4 };
  const room = safe.h - brandRow - u * 4;
  const blocks = copyBlocksWithin(scene, { x: safe.x, width, maxHeight: room, tone: toneOn(scene, "primary"), headlineSize: u * 12.4 });
  drawBackdrop(scene, centre(slot), slot.h * 0.74);
  brandMarkOnPrimary(scene, { x: safe.x, y: safe.y, maxWidth: width });
  if (photos.length) drawSnapshot(scene, slot);
  drawStack(blocks, safe.y + safe.h - room + (room - stackHeight(blocks)) / 2);
}

/**
 * Vertical video: mark and copy in the interface-safe box, the snapshot large
 * below it where the app's controls may only cover picture.
 */
function drawStory(scene: Scene): void {
  const { W, H, u, safe, photos } = scene;
  const column = copyColumn(scene);
  const top = safe.y + u * 8.2 + u * 4.4;
  const room = safe.y + safe.h - top;
  const blocks: Block[] = copyBlocksWithin(scene, { x: column.x, width: column.w, maxHeight: room, tone: toneOn(scene, "primary"), headlineSize: u * 11.6 });
  const copyHeight = stackHeight(blocks);
  if (!photos.length) {
    drawBackdrop(scene, { x: W * 0.82, y: H * 0.78 }, W * 0.6);
    brandMarkOnPrimary(scene, { x: safe.x, y: safe.y, maxWidth: safe.w });
    drawStack(blocks, top + (room - copyHeight) / 2);
    return;
  }
  const slotTop = top + copyHeight + u * 5;
  const slot: Rect = { x: u * 6, y: slotTop, w: W - u * 12, h: H - slotTop - u * 8 };
  drawBackdrop(scene, centre(slot), slot.w * 0.72);
  brandMarkOnPrimary(scene, { x: safe.x, y: safe.y, maxWidth: safe.w });
  drawStack(blocks, top);
  drawSnapshot(scene, slot);
}

/**
 * A real offer as a bold brand-colour poster: big headline, the details, a
 * snapshot of the work and the button. The planner only chooses it when the
 * contractor entered an offer; the template itself adds no wording.
 */
export const offerTemplate: ImageTemplate = {
  id: "offer",
  photoCount: 1,
  draw(scene) {
    const shape = shapeOf(scene);
    if (shape === "story") drawStory(scene);
    else if (shape === "wide") drawSideBySide(scene);
    else drawStacked(scene);
  },
};
