import "server-only";
import { ensureContrast, rgba } from "@/lib/color";
import { drawText, fillRoundRect, fitText, icon, roundRect, withClip, withShadow, type Rect, type TextLayout } from "../draw";
import { brandMark, copyBlocksWithin, copyColumn, darkBackdrop, drawStack, legalBlock, shapeOf, stackHeight, toneOn, type Block, type Tone } from "../components";
import type { ImageTemplate, Scene } from "../types";

/** Height of the phone as a multiple of its width. */
const PHONE_ASPECT = 2.05;
/** Two options keep the price range, the point of the mock-up, in view when the phone runs off the canvas. */
const MAX_OPTIONS = 2;
const SCREEN = "#ffffff";
const SCREEN_INK = "#0b1220";

/** Copy sits on a flat dark wash here, so it needs no shadow to stay readable. */
function tone(scene: Scene): Tone {
  return { ...toneOn(scene, "photo"), shadow: false };
}

/** Out-of-focus job photo under a dark wash, with a glow of the brand colour behind the phone. */
function drawBackdrop(scene: Scene, glow: { x: number; y: number }, radius: number): void {
  const { ctx, W, H, palette } = scene;
  darkBackdrop(scene, 0, 0.82);
  // A pale brand colour is deepened first: the glow reaches behind the white copy and must stay dark under it.
  const tint = ensureContrast(palette.primary, "#ffffff", 4.5);
  const g = ctx.createRadialGradient(glow.x, glow.y, 0, glow.x, glow.y, radius);
  g.addColorStop(0, rgba(tint, 0.75));
  g.addColorStop(1, rgba(tint, 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

/**
 * A phone showing a simplified quote form: pick a service, see a price range,
 * continue. Only the service names are real text, taken from the spec's
 * bullets; everything else is drawn as plain bars, so the mock-up never shows
 * a price or a claim the contractor did not make.
 *
 * Service names are written only on rows that end above `textBottom` (the
 * edge of the safe area) and that fit the row; other rows stay blank.
 */
function drawPhone(scene: Scene, frame: Rect, services: string[], textBottom: number): void {
  const { ctx, u, palette, fonts } = scene;
  const p = frame.w / 100; // the mock-up is designed on a 100-unit-wide phone
  // The brand colour as it reads on a white screen; a pale primary would vanish there.
  const brandInk = palette.primaryOnPaper;
  const bar = (x: number, y: number, w: number, h: number, alpha: number) => fillRoundRect(ctx, { x, y, w, h }, h / 2, rgba(SCREEN_INK, alpha));

  withShadow(ctx, { color: rgba("#000000", 0.5), blur: u * 6, offsetY: u * 2 }, () => fillRoundRect(ctx, frame, p * 14, "#05070b"));
  roundRect(ctx, { x: frame.x + 1, y: frame.y + 1, w: frame.w - 2, h: frame.h - 2 }, p * 14);
  ctx.strokeStyle = rgba("#ffffff", 0.22);
  ctx.lineWidth = 2;
  ctx.stroke();

  const bezel = p * 3.6;
  const screen: Rect = { x: frame.x + bezel, y: frame.y + bezel, w: frame.w - bezel * 2, h: frame.h - bezel * 2 };
  withClip(ctx, screen, p * 10.6, () => {
    ctx.fillStyle = SCREEN;
    ctx.fillRect(screen.x, screen.y, screen.w, screen.h);
    fillRoundRect(ctx, { x: frame.x + p * 37, y: screen.y + p * 3, w: p * 26, h: p * 5.6 }, p * 2.8, "#05070b");

    const x = screen.x + p * 7;
    const w = screen.w - p * 14;
    let y = screen.y + p * 15;

    // Page header: the business's mark and name, as bars.
    fillRoundRect(ctx, { x, y, w: p * 9, h: p * 9 }, p * 2.4, brandInk);
    bar(x + p * 12, y + p * 2.9, p * 34, p * 3.2, 0.78);
    y += p * 17;

    // The question.
    bar(x, y, w * 0.74, p * 4.6, 0.86);
    y += p * 10.5;

    // Service options; the first is the chosen one.
    const rowH = p * 13.4;
    const rowGap = p * 2.8;
    for (let i = 0; i < MAX_OPTIONS; i++) {
      const row: Rect = { x, y, w, h: rowH };
      const chosen = i === 0;
      fillRoundRect(ctx, row, p * 3.6, chosen ? rgba(brandInk, 0.1) : SCREEN);
      roundRect(ctx, { x: row.x + 1, y: row.y + 1, w: row.w - 2, h: row.h - 2 }, p * 3.6);
      ctx.strokeStyle = chosen ? brandInk : rgba(SCREEN_INK, 0.16);
      ctx.lineWidth = chosen ? p * 0.9 : p * 0.5;
      ctx.stroke();
      const dot = { x: row.x + p * 7, y: row.y + rowH / 2, r: p * 2.7 };
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, dot.r, 0, Math.PI * 2);
      ctx.strokeStyle = chosen ? brandInk : rgba(SCREEN_INK, 0.3);
      ctx.lineWidth = p * 0.8;
      ctx.stroke();
      if (chosen) {
        ctx.beginPath();
        ctx.arc(dot.x, dot.y, dot.r * 0.5, 0, Math.PI * 2);
        ctx.fillStyle = brandInk;
        ctx.fill();
      }
      const textX = row.x + p * 13.5;
      const maxWidth = row.x + row.w - p * 4 - textX;
      const name = services[i];
      const label = name && row.y + rowH <= textBottom ? fitText(ctx, name, { font: fonts.bodyBold, maxWidth, maxHeight: rowH, maxLines: 1, maxSize: p * 6.2, minSize: p * 5.2 }) : null;
      if (label && !label.truncated && label.width <= maxWidth) drawText(ctx, label, textX, row.y + (rowH - label.capHeight) / 2, { color: SCREEN_INK });
      else bar(textX, row.y + rowH / 2 - p * 1.6, maxWidth * (0.52 + 0.14 * i), p * 3.2, 0.5);
      y += rowH + rowGap;
    }
    y += p * 2.6;

    // The estimate: two amounts as bars and the range between them on a track.
    const card: Rect = { x, y, w, h: p * 33 };
    fillRoundRect(ctx, card, p * 4.4, rgba(SCREEN_INK, 0.055));
    bar(card.x + p * 6, card.y + p * 6, p * 26, p * 2.8, 0.3);
    bar(card.x + p * 6, card.y + p * 12.4, p * 21, p * 5.6, 0.86);
    bar(card.x + p * 30, card.y + p * 14.5, p * 5, p * 1.4, 0.4);
    bar(card.x + p * 38, card.y + p * 12.4, p * 21, p * 5.6, 0.86);
    const track: Rect = { x: card.x + p * 6, y: card.y + p * 24.4, w: card.w - p * 12, h: p * 2.8 };
    fillRoundRect(ctx, track, track.h / 2, rgba(SCREEN_INK, 0.12));
    const from = track.x + track.w * 0.24;
    const to = track.x + track.w * 0.72;
    fillRoundRect(ctx, { x: from, y: track.y, w: to - from, h: track.h }, track.h / 2, palette.accent);
    for (const knobX of [from, to]) {
      ctx.beginPath();
      ctx.arc(knobX, track.y + track.h / 2, p * 3.3, 0, Math.PI * 2);
      ctx.fillStyle = SCREEN;
      ctx.fill();
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = p * 1.3;
      ctx.stroke();
    }
    y += card.h + p * 6;

    // The form's own button.
    const button: Rect = { x, y, w, h: p * 13 };
    fillRoundRect(ctx, button, button.h / 2, palette.accent);
    fillRoundRect(ctx, { x: button.x + button.w / 2 - p * 17, y: button.y + button.h / 2 - p * 1.6, w: p * 26, h: p * 3.2 }, p * 1.6, rgba(palette.onAccent, 0.9));
    icon(ctx, "arrowRight", button.x + button.w / 2 + p * 12, button.y + button.h / 2 - p * 2.8, p * 5.6, palette.onAccent, 2.6);

    bar(screen.x + screen.w / 2 - p * 15, screen.y + screen.h - p * 5.4, p * 30, p * 1.6, 0.3);
  });
}

/**
 * The quote page address fitted to `maxWidth`. An address too long for one
 * line breaks after its last slash rather than shrinking past readability.
 */
function urlLines(scene: Scene, maxWidth: number): TextLayout[] {
  const { ctx, u, fonts, brand } = scene;
  const fit = (text: string) => fitText(ctx, text, { font: fonts.bodyBold, maxWidth, maxHeight: Infinity, maxLines: 1, maxSize: u * 2.7, minSize: u * 2.15 });
  const whole = fit(brand.displayUrl);
  const slash = brand.displayUrl.lastIndexOf("/");
  if (whole.width <= maxWidth || slash < 0) return [whole];
  return [fit(brand.displayUrl.slice(0, slash + 1)), fit(brand.displayUrl.slice(slash + 1))];
}

/**
 * QR code on a white card with the typed address under it, for people who see
 * the ad on a second screen. The card takes the height on offer between a
 * size phone cameras read reliably and a size that would crowd the layout.
 */
function qrBlock(scene: Scene, x: number, width: number, maxHeight: number): Block {
  const { ctx, u, qr } = scene;
  const pad = u * 1.5;
  const lines = urlLines(scene, width);
  const lineGap = u * 1.5;
  // Full line heights, descenders included: "q" and "p" in the address hang below the baseline.
  const urlHeight = lines.reduce((sum, line) => sum + lineGap + line.height, u * 0.9);
  const card = Math.max(u * 14.5, Math.min(u * 27, width, maxHeight - urlHeight));
  return {
    gap: 0,
    height: card + urlHeight,
    draw: (y) => {
      const box: Rect = { x, y, w: card, h: card };
      withShadow(ctx, { color: rgba("#000000", 0.35), blur: u * 3, offsetY: u }, () => fillRoundRect(ctx, box, u * 2.2, "#ffffff"));
      if (qr) ctx.drawImage(qr, box.x + pad, box.y + pad, card - pad * 2, card - pad * 2);
      let cursor = y + card + u * 0.9 + lineGap;
      for (const line of lines) {
        drawText(ctx, line, x, cursor, { color: "#ffffff" });
        cursor += line.height + lineGap;
      }
    },
  };
}

/**
 * Mark and copy across the top; below, the QR code on the left and the phone
 * on the right. The phone keeps its width, so when the copy is long it simply
 * runs off the bottom edge, which shows its upper, more telling half.
 */
function drawStacked(scene: Scene, services: string[]): void {
  const { W, H, u, safe } = scene;
  const tall = H / W > 1.2;
  const bottom = safe.y + safe.h;
  const top = safe.y + u * 8.2 + u * 4.4;
  const gap = u * 5;
  const phoneWidth = u * (tall ? 40 : 36);
  const leftWidth = safe.w - phoneWidth - u * 5;
  const blocks = copyBlocksWithin(scene, {
    x: safe.x,
    width: safe.w,
    maxHeight: bottom - top - gap - u * 31,
    tone: tone(scene),
    headlineSize: u * (tall ? 12.4 : 10.4),
    buttonHeight: u * 9.6,
    proof: false,
    legal: false,
  });
  const sectionTop = top + stackHeight(blocks) + gap;
  const phone: Rect = { x: safe.x + safe.w - phoneWidth, y: sectionTop, w: phoneWidth, h: phoneWidth * PHONE_ASPECT };

  drawBackdrop(scene, { x: phone.x + phone.w / 2, y: sectionTop + (H - sectionTop) / 2 }, phoneWidth * 1.5);
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: safe.w });
  drawStack(blocks, top);
  drawPhone(scene, phone, services, bottom);

  const legal = legalBlock(scene, { x: safe.x, width: leftWidth, color: "#ffffff" });
  legal?.draw(bottom - legal.height);
  const floor = bottom - (legal ? legal.height + legal.gap + u * 1.4 : 0);
  const code = qrBlock(scene, safe.x, leftWidth, floor - sectionTop);
  // Centred beside the phone's visible part, never lower than the licence line allows.
  const visible = Math.min(phone.y + phone.h, H) - sectionTop;
  code.draw(Math.min(floor - code.height, sectionTop + Math.max(0, (visible - code.height) / 2)));
}

/** 16:9: mark and copy on the left, QR code in the middle, the whole phone on the right. */
function drawSideBySide(scene: Scene, services: string[]): void {
  const { u, safe } = scene;
  const phoneWidth = u * 38;
  const codeWidth = u * 36;
  const phone: Rect = { x: safe.x + safe.w - phoneWidth, y: safe.y + (safe.h - phoneWidth * PHONE_ASPECT) / 2, w: phoneWidth, h: phoneWidth * PHONE_ASPECT };
  const codeX = phone.x - u * 6 - codeWidth;
  const width = codeX - u * 7 - safe.x;
  const room = safe.h - u * 8.2 - u * 4;
  const blocks = copyBlocksWithin(scene, { x: safe.x, width, maxHeight: room, tone: tone(scene), headlineSize: u * 10.6, proof: false });

  drawBackdrop(scene, { x: phone.x + phone.w / 2, y: phone.y + phone.h / 2 }, phoneWidth * 1.5);
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: width });
  drawStack(blocks, safe.y + safe.h - room + (room - stackHeight(blocks)) / 2);
  drawPhone(scene, phone, services, safe.y + safe.h);
  const code = qrBlock(scene, codeX, codeWidth, safe.h);
  code.draw(safe.y + (safe.h - code.height) / 2);
}

/**
 * Vertical video: mark and copy in the interface-safe box, the phone below it
 * running off the bottom edge. No QR code (the viewer is already on a phone)
 * and no text on the phone, which sits under the app's own controls.
 */
function drawStory(scene: Scene): void {
  const { W, H, u, safe } = scene;
  const column = copyColumn(scene);
  const top = safe.y + u * 8.2 + u * 4.4;
  const blocks = copyBlocksWithin(scene, { x: column.x, width: column.w, maxHeight: safe.y + safe.h - top, tone: tone(scene), headlineSize: u * 10.6, proof: false });
  const phoneWidth = u * 54;
  const phoneTop = top + stackHeight(blocks) + u * 5.5;
  drawBackdrop(scene, { x: W / 2, y: phoneTop + (H - phoneTop) / 2 }, phoneWidth * 1.35);
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: safe.w });
  drawStack(blocks, top);
  drawPhone(scene, { x: (W - phoneWidth) / 2, y: phoneTop, w: phoneWidth, h: phoneWidth * PHONE_ASPECT }, [], 0);
}

/**
 * The product hook: get a price range on your phone in a minute. A phone
 * mock-up of the quote form, headline, button and, outside vertical video, a
 * QR code with the address of the quote page under it.
 */
export const instantQuoteTemplate: ImageTemplate = {
  id: "instant_quote",
  photoCount: 1,
  needsBlur: true,
  needsQr: true,
  draw(scene) {
    const services = scene.spec.bullets.filter((item) => item.trim()).slice(0, MAX_OPTIONS);
    const shape = shapeOf(scene);
    if (shape === "story") drawStory(scene);
    else if (shape === "wide") drawSideBySide(scene, services);
    else drawStacked(scene, services);
  },
};
