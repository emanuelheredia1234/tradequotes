import "server-only";
import { rgba } from "@/lib/color";
import { fillRoundRect, scrim, withShadow, type Rect } from "../draw";
import { brandMark, copyBlocks, copyColumn, drawStack, legalBlock, photoFill, shapeOf, stackHeight, toneOn } from "../components";
import type { ImageTemplate, Scene } from "../types";

/** Keeps the white brand mark readable over a bright sky or ceiling. */
function topScrim(scene: Scene, width = scene.W): void {
  scrim(scene.ctx, { x: 0, y: 0, w: width, h: scene.H * 0.26 }, { from: "top", color: scene.palette.ink, strength: 0.5 });
}

/** Copy centred in the free part of a panel, with the licence line pinned to the panel's bottom edge. */
function drawPanelCopy(scene: Scene, area: Rect, headlineSize: number, align: "left" | "center"): void {
  const tone = toneOn(scene, "primary");
  const legal = legalBlock(scene, { x: area.x, width: area.w, color: tone.text, align });
  const room = area.h - (legal ? legal.gap + legal.height : 0);
  const blocks = copyBlocks(scene, { x: area.x, width: area.w, maxHeight: room, tone, align, headlineSize, legal: false });
  drawStack(blocks, area.y + (room - stackHeight(blocks)) / 2);
  legal?.draw(area.y + area.h - legal.height);
}

/**
 * Photo above, solid brand panel below. The seam moves with the copy: short
 * copy leaves more of the photo, long copy pushes the panel up into it.
 */
function drawStacked(scene: Scene, align: "left" | "center"): void {
  const { ctx, W, H, u, safe, palette } = scene;
  const tallish = H / W > 1.2;
  const photoShare = tallish ? { min: 0.4, max: 0.64 } : { min: 0.32, max: 0.56 };
  const pad = u * 5.6;
  const bottom = safe.y + safe.h;
  const tone = toneOn(scene, "primary");
  const legal = legalBlock(scene, { x: safe.x, width: safe.w, color: tone.text, align });
  const legalH = legal ? legal.gap + legal.height : 0;
  const headlineSize = u * (tallish ? 12.4 : 10.8);
  const measure = copyBlocks(scene, { x: safe.x, width: safe.w, maxHeight: bottom - H * photoShare.min - pad - legalH, tone, align, headlineSize, legal: false });
  const needed = pad + stackHeight(measure) + legalH + (H - bottom);
  const panelTop = Math.max(H * photoShare.min, Math.min(H * photoShare.max, H - needed));

  photoFill(scene, 0, { x: 0, y: 0, w: W, h: panelTop });
  topScrim(scene);
  ctx.fillStyle = palette.primary;
  ctx.fillRect(0, panelTop, W, H - panelTop);
  // A thin accent rule gives the seam a deliberate edge whatever the photo's colours are.
  ctx.fillStyle = palette.accent;
  ctx.fillRect(0, panelTop, W, u * 0.9);

  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: safe.w });
  drawPanelCopy(scene, { x: safe.x, y: panelTop + pad, w: safe.w, h: bottom - panelTop - pad }, headlineSize, align);
}

/** Vertical video: the photo runs edge to edge and the panel becomes a card inside the interface-safe box. */
function drawStory(scene: Scene): void {
  const { ctx, u, safe, palette } = scene;
  const column = copyColumn(scene);
  const pad = u * 4.8;
  const brandRow = u * 8.2;
  const tone = toneOn(scene, "primary");
  const textWidth = column.w - pad * 2;
  const blocks = copyBlocks(scene, {
    x: safe.x + pad,
    width: textWidth,
    maxHeight: safe.h - brandRow - u * 6 - pad * 2,
    tone,
    headlineSize: u * 10.4,
  });
  const cardH = stackHeight(blocks) + pad * 2;
  const card: Rect = { x: safe.x, y: safe.y + safe.h - cardH, w: safe.w, h: cardH };

  photoFill(scene, 0, { x: 0, y: 0, w: scene.W, h: scene.H });
  topScrim(scene);
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: safe.w });
  withShadow(ctx, { color: rgba("#000000", 0.35), blur: u * 5, offsetY: u * 1.6 }, () => fillRoundRect(ctx, card, u * 3.4, palette.primary));
  fillRoundRect(ctx, { x: card.x, y: card.y + u * 3.4, w: u * 0.9, h: card.h - u * 6.8 }, u * 0.45, palette.accent);
  drawStack(blocks, card.y + pad);
}

/** 16:9: photo with the brand mark on the left, brand panel with the copy on the right. */
function drawSideBySide(scene: Scene): void {
  const { ctx, W, H, u, safe, palette } = scene;
  const seam = W * 0.54;
  photoFill(scene, 0, { x: 0, y: 0, w: seam, h: H });
  topScrim(scene, seam);
  ctx.fillStyle = palette.primary;
  ctx.fillRect(seam, 0, W - seam, H);
  ctx.fillStyle = palette.accent;
  ctx.fillRect(seam, 0, u * 0.9, H);

  // The mark sits on the photo: its monogram tile is brand-coloured and would vanish on the panel.
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: seam - safe.x - u * 4 });
  const x = seam + u * 6.4;
  drawPanelCopy(scene, { x, y: safe.y, w: safe.x + safe.w - x, h: safe.h }, u * 11, "left");
}

/** Photo plus a solid brand-colour panel: readable whatever the photo looks like. */
export const splitTemplate: ImageTemplate = {
  id: "split",
  photoCount: 1,
  draw(scene) {
    const shape = shapeOf(scene);
    if (shape === "story") drawStory(scene);
    else if (shape === "wide") drawSideBySide(scene);
    else drawStacked(scene, shape === "landscape" ? "center" : "left");
  },
};
