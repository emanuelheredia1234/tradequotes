import "server-only";
import { rgba } from "@/lib/color";
import { fillRoundRect, scrim, withShadow, type Rect } from "../draw";
import { badge, brandMark, copyBlocks, copyColumn, darkBackdrop, drawStack, photoFill, shapeOf, stackHeight, toneOn } from "../components";
import type { ImageTemplate, Scene } from "../types";
import { splitTemplate } from "./split";

const BEFORE = "Before";
const AFTER = "After";
/** With a single photo there is no comparison to label, only the finished job. */
const RESULT = "The result";

/** Round grip on the divider, the visual shorthand for a before/after comparison. */
function drawHandle(scene: Scene, cx: number, cy: number, vertical: boolean): void {
  const { ctx, u, palette } = scene;
  const r = u * 3.9;
  withShadow(ctx, { color: rgba("#000000", 0.35), blur: u * 1.8, offsetY: u * 0.4 }, () => {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
  });
  ctx.save();
  ctx.translate(cx, cy);
  // Drawn for a vertical divider (arrows point left and right) and turned for a horizontal one.
  if (!vertical) ctx.rotate(Math.PI / 2);
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = u * 0.62;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const dir of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(dir * r * 0.22, -r * 0.34);
    ctx.lineTo(dir * r * 0.56, 0);
    ctx.lineTo(dir * r * 0.22, r * 0.34);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * The comparison itself: two photos in one white frame with a divider and
 * grip. Wide frames split left/right; squarer ones stack, which keeps more of
 * a typical landscape job photo in view. One photo fills the frame alone.
 */
function drawPair(scene: Scene, frame: Rect): void {
  const { ctx, u, photos } = scene;
  const border = u * 0.8;
  const radius = u * 2.6;
  const labelPad = u * 2.2;
  withShadow(ctx, { color: rgba("#000000", 0.4), blur: u * 4.5, offsetY: u * 1.6 }, () => fillRoundRect(ctx, frame, radius, "#ffffff"));
  const inner: Rect = { x: frame.x + border, y: frame.y + border, w: frame.w - border * 2, h: frame.h - border * 2 };
  const r = radius - border;

  if (photos.length < 2) {
    photoFill(scene, 0, inner, { radius: r });
    badge(scene, RESULT, { x: inner.x + labelPad, y: inner.y + labelPad, style: "accent" });
    return;
  }

  const sideBySide = frame.w / frame.h >= 1.25;
  const first: Rect = sideBySide ? { ...inner, w: (inner.w - border) / 2 } : { ...inner, h: (inner.h - border) / 2 };
  const second: Rect = sideBySide ? { ...first, x: first.x + first.w + border } : { ...first, y: first.y + first.h + border };
  photoFill(scene, 0, first, { radius: sideBySide ? [r, 0, 0, r] : [r, r, 0, 0] });
  photoFill(scene, 1, second, { radius: sideBySide ? [0, r, r, 0] : [0, 0, r, r] });
  badge(scene, BEFORE, { x: first.x + labelPad, y: first.y + labelPad, style: "dark" });
  badge(scene, AFTER, { x: second.x + labelPad, y: second.y + labelPad, style: "accent" });
  drawHandle(scene, sideBySide ? second.x - border / 2 : inner.x + inner.w / 2, sideBySide ? inner.y + inner.h / 2 : second.y - border / 2, sideBySide);
}

/**
 * Brand mark, comparison frame, then the copy. The frame is guaranteed a share
 * of the height (the photos are the message) and takes whatever more the copy
 * leaves; the copy is set a little smaller than in text-led templates.
 */
function drawStacked(scene: Scene, headlineSize: number): void {
  const { W, H, u, safe } = scene;
  const frameTop = safe.y + u * 8.2 + u * 3.8;
  const frameGap = u * 4.4;
  const minFrame = H * (H / W > 1.2 ? 0.4 : 0.36);
  const blocks = copyBlocks(scene, {
    x: safe.x,
    width: safe.w,
    maxHeight: safe.y + safe.h - frameTop - minFrame - frameGap,
    tone: toneOn(scene, "photo"),
    headlineSize,
    subSize: u * 3.8,
    buttonHeight: u * 9.2,
  });
  const copyTop = safe.y + safe.h - stackHeight(blocks);
  // The "after" photo, out of focus: atmosphere without competing with the framed pair.
  darkBackdrop(scene, scene.photos.length - 1);
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: safe.w });
  drawPair(scene, { x: safe.x, y: frameTop, w: safe.w, h: copyTop - frameGap - frameTop });
  drawStack(blocks, copyTop);
}

/** 16:9: the comparison on the left at full height, mark and copy on the right. */
function drawSideBySide(scene: Scene): void {
  const { u, safe } = scene;
  const frame: Rect = { x: safe.x, y: safe.y, w: safe.w * 0.56, h: safe.h };
  const x = frame.x + frame.w + u * 6;
  const width = safe.x + safe.w - x;
  const brandBottom = safe.y + u * 8.2;
  const room = safe.y + safe.h - brandBottom - u * 4;
  const blocks = copyBlocks(scene, { x, width, maxHeight: room, tone: toneOn(scene, "photo"), headlineSize: u * 10.4 });
  // The "after" photo, out of focus: atmosphere without competing with the framed pair.
  darkBackdrop(scene, scene.photos.length - 1);
  drawPair(scene, frame);
  brandMark(scene, { x, y: safe.y, color: "#ffffff", maxWidth: width });
  drawStack(blocks, safe.y + safe.h - stackHeight(blocks));
}

/**
 * Vertical video: "before" fills the top of the screen and "after" the bottom,
 * edge to edge, with the copy on a band between them. The band and both labels
 * stay inside the interface-safe box; only photo runs under the app's controls.
 */
function drawStory(scene: Scene): void {
  const { ctx, W, H, u, safe, palette, photos } = scene;
  const column = copyColumn(scene);
  const pad = u * 4.6;
  const labelH = u * 6.15;
  const labelGap = u * 2.6;
  const bandBottom = safe.y + safe.h - labelH - labelGap;
  const minBandTop = safe.y + u * 8.2 + u * 4 + labelH + labelGap;
  const blocks = copyBlocks(scene, {
    x: column.x,
    width: column.w,
    maxHeight: bandBottom - minBandTop - pad * 2,
    tone: toneOn(scene, "photo"),
    headlineSize: u * 10.4,
  });
  const bandTop = bandBottom - stackHeight(blocks) - pad * 2;

  if (photos.length < 2) {
    photoFill(scene, 0, { x: 0, y: 0, w: W, h: H });
  } else {
    photoFill(scene, 0, { x: 0, y: 0, w: W, h: bandTop });
    photoFill(scene, 1, { x: 0, y: bandBottom, w: W, h: H - bandBottom });
  }
  // The brand mark sits well down the photo here (below the app's own header), so the tone is held that far.
  scrim(ctx, { x: 0, y: 0, w: W, h: bandTop }, { from: "top", color: palette.ink, strength: 0.62, hold: 0.45 });
  ctx.fillStyle = palette.ink;
  ctx.fillRect(0, bandTop, W, bandBottom - bandTop);
  ctx.fillStyle = palette.accent;
  ctx.fillRect(0, bandTop, W, u * 0.8);
  ctx.fillRect(0, bandBottom - u * 0.8, W, u * 0.8);

  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: safe.w });
  if (photos.length < 2) {
    badge(scene, RESULT, { x: column.x, y: bandTop - labelGap - labelH, style: "accent" });
  } else {
    badge(scene, BEFORE, { x: column.x, y: bandTop - labelGap - labelH, style: "dark" });
    badge(scene, AFTER, { x: column.x, y: bandBottom + labelGap, style: "accent" });
  }
  drawStack(blocks, bandTop + pad);
}

/**
 * Before / after comparison of one job: `photos[0]` is "before", `photos[1]`
 * "after". With a single photo it is shown as the finished result. The labels
 * make a factual claim about the photos, so with no photos at all there is
 * nothing to label and the split layout, which reads on the brand colour
 * alone, carries the copy instead.
 */
export const beforeAfterTemplate: ImageTemplate = {
  id: "before_after",
  photoCount: 2,
  needsBlur: true,
  draw(scene) {
    if (!scene.photos.length) {
      splitTemplate.draw(scene);
      return;
    }
    const shape = shapeOf(scene);
    if (shape === "story") drawStory(scene);
    else if (shape === "wide") drawSideBySide(scene);
    else drawStacked(scene, scene.u * (shape === "landscape" ? 8.6 : 9.8));
  },
};
