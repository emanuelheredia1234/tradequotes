import "server-only";
import { Path2D } from "@napi-rs/canvas";
import { rgba } from "@/lib/color";
import { scrim } from "../draw";
import { brandMark, chipFlow, copyBlocksWithin, copyColumn, darkBackdrop, drawStack, markScrim, photoBackground, shapeOf, stackHeight, toneOn, type Block, type Chip } from "../components";
import type { ImageTemplate, Scene } from "../types";

const MAX_AREAS = 4;
/** Map-pin outline on a 24-unit grid, its tip at (12, 22). */
const PIN = new Path2D("M12 22s-7.2-6.6-7.2-12.2a7.2 7.2 0 0 1 14.4 0C19.2 15.4 12 22 12 22z");

/**
 * The location motif: a map pin standing on two rings, as on a map app. Its
 * tip is at (x, y); `size` is the pin's height.
 */
function drawPin(scene: Scene, x: number, y: number, size: number): void {
  const { ctx, palette } = scene;
  const tone = toneOn(scene, "photo");
  const fill = tone.badge === "accent" ? palette.accent : "#ffffff";
  const hole = tone.badge === "accent" ? palette.onAccent : palette.ink;
  for (const [reach, alpha] of [
    [1.25, 0.2],
    [0.72, 0.34],
  ]) {
    ctx.beginPath();
    ctx.ellipse(x, y, size * reach, size * reach * 0.34, 0, 0, Math.PI * 2);
    ctx.fillStyle = rgba("#ffffff", alpha);
    ctx.fill();
  }
  ctx.save();
  ctx.translate(x - (size * 12) / 22, y - size);
  ctx.scale(size / 22, size / 22);
  ctx.shadowColor = rgba("#000000", 0.4);
  ctx.shadowBlur = size * 0.16;
  ctx.shadowOffsetY = size * 0.05;
  ctx.fillStyle = fill;
  ctx.fill(PIN);
  ctx.shadowColor = "transparent";
  ctx.beginPath();
  ctx.arc(12, 9.8, 2.9, 0, Math.PI * 2);
  ctx.fillStyle = hole;
  ctx.fill();
  ctx.restore();
}

/**
 * Where the business works: its city as a filled chip with a pin, then the
 * nearby areas from the spec as outlined chips. Null when the business gave
 * neither.
 */
function areaChips(scene: Scene, x: number, width: number, maxRows: number): Block | null {
  const { u, spec, brand, palette } = scene;
  const tone = toneOn(scene, "photo");
  const city: Chip[] = brand.city
    ? [{ text: brand.city, icon: "pin", fill: tone.badge === "accent" ? palette.accent : "#ffffff", color: tone.badge === "accent" ? palette.onAccent : palette.ink }]
    : [];
  const areas: Chip[] = spec.bullets
    .filter((area) => area.trim())
    .slice(0, MAX_AREAS)
    .map((text) => ({ text, fill: rgba(palette.ink, 0.5), color: "#ffffff", stroke: rgba("#ffffff", 0.75) }));
  return chipFlow(scene, [...city, ...areas], { x, width, gap: 0, size: u * 2.9, maxRows });
}

/**
 * The job photo full bleed. Without one, the brand-colour gradient under a
 * dark wash: the copy, chips and pin are white here whatever the brand colour.
 */
function background(scene: Scene): void {
  if (scene.photos.length) photoBackground(scene, 0);
  else darkBackdrop(scene, 0, 0.6);
}

/** Area chips above the standard copy stack, fitted together into `room`. */
function contentBlocks(scene: Scene, x: number, width: number, room: number, headlineSize: number, chipRows: number): Block[] {
  const { u } = scene;
  const chips = areaChips(scene, x, width, chipRows);
  const gap = u * 3.6;
  const copy = copyBlocksWithin(scene, { x, width, maxHeight: room - (chips ? chips.height + gap : 0), tone: toneOn(scene, "photo"), headlineSize, badge: false });
  return chips ? [chips, { ...copy[0], gap }, ...copy.slice(1)] : copy;
}

/** Photo with the copy stacked at the bottom over a dark fade, the pin in the clear part of the picture. */
function drawStacked(scene: Scene): void {
  const { ctx, W, H, u, safe, palette } = scene;
  const tall = H / W > 1.2;
  const ceiling = safe.y + u * 8.2 + u * 5;
  const blocks = contentBlocks(scene, safe.x, safe.w, safe.y + safe.h - ceiling, u * (tall ? 12.6 : 10.8), tall ? 3 : 2);
  const top = safe.y + safe.h - stackHeight(blocks);
  background(scene);
  // An even tone behind the whole stack, melting into the photo above it; a lighter one under the brand mark.
  const fade = H * 0.22;
  const start = Math.max(0, top - fade);
  scrim(ctx, { x: 0, y: start, w: W, h: H - start }, { from: "bottom", color: palette.ink, strength: 0.72, hold: Math.max(0, (H - start - fade * 1.25) / (H - start)) });
  scrim(ctx, { x: 0, y: start, w: W, h: H - start }, { from: "bottom", color: palette.ink, strength: 0.5, reach: 0.8 });
  markScrim(scene);
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: safe.w });
  const clear = top - ceiling;
  if (clear >= u * 30) drawPin(scene, safe.x + safe.w * 0.7, ceiling + clear * 0.62, Math.min(u * 19, clear * 0.42));
  drawStack(blocks, top);
}

/** 16:9: copy in a column on the left over a sideways fade, the pin on the open right half. */
function drawSideBySide(scene: Scene): void {
  const { ctx, W, H, u, safe, palette } = scene;
  const width = Math.min(safe.w * 0.64, W * 0.5);
  const blocks = contentBlocks(scene, safe.x, width, safe.h - u * 8.2 - u * 5, u * 10.8, 2);
  background(scene);
  scrim(ctx, { x: 0, y: 0, w: W, h: H }, { from: "left", color: palette.ink, strength: 0.86, reach: Math.min(1, (safe.x + width) / W + 0.3), hold: 0.5 });
  markScrim(scene);
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: width });
  drawPin(scene, W * 0.78, H * 0.6, u * 22);
  drawStack(blocks, safe.y + safe.h - stackHeight(blocks));
}

/**
 * Vertical video: the copy ends at the bottom of the interface-safe box over a
 * dark band that fades out both ways, and the pin stands in the open picture
 * below it.
 */
function drawStory(scene: Scene): void {
  const { ctx, W, H, u, safe, palette } = scene;
  const column = copyColumn(scene);
  const ceiling = safe.y + u * 8.2 + u * 5;
  const bottom = safe.y + safe.h;
  const blocks = contentBlocks(scene, column.x, column.w, bottom - ceiling, u * 10.6, 3);
  const top = bottom - stackHeight(blocks);
  const fade = H * 0.14;
  background(scene);
  scrim(ctx, { x: 0, y: 0, w: W, h: top }, { from: "bottom", color: palette.ink, strength: 0.78, reach: Math.min(1, fade / top) });
  ctx.fillStyle = rgba(palette.ink, 0.78);
  ctx.fillRect(0, top, W, bottom + u * 4 - top);
  scrim(ctx, { x: 0, y: bottom + u * 4, w: W, h: fade }, { from: "top", color: palette.ink, strength: 0.78 });
  markScrim(scene);
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: safe.w });
  drawPin(scene, W / 2, bottom + (H - bottom) * 0.6, u * 20);
  drawStack(blocks, top);
}

/**
 * "We work where you live": the job photo full bleed, a map-pin motif, the
 * business's city and the nearby areas from the spec's bullets, headline and
 * button. Place names are shown exactly as given; none are added.
 */
export const serviceAreaTemplate: ImageTemplate = {
  id: "service_area",
  photoCount: 1,
  draw(scene) {
    const shape = shapeOf(scene);
    if (shape === "story") drawStory(scene);
    else if (shape === "wide") drawSideBySide(scene);
    else drawStacked(scene);
  },
};
