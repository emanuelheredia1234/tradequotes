import "server-only";
import { rgba } from "@/lib/color";
import { drawText, fillRoundRect, fitText, quoteMark, stars, withShadow, type Rect } from "../draw";
import {
  brandMark,
  buttonBlock,
  copyColumn,
  darkBackdrop,
  drawStack,
  legalBlock,
  photoFill,
  shapeOf,
  stackHeight,
  textBlock,
  toneOn,
  type Block,
} from "../components";
import type { ImageTemplate, Scene } from "../types";
import type { Review } from "@/lib/types";
import { splitTemplate } from "./split";

/** Where the review was left, stated plainly. Unknown sources get the neutral wording. */
function sourceLabel(source: string): string {
  if (source === "google") return "Google review";
  if (source === "facebook") return "Facebook review";
  return "Customer review";
}

interface Card extends Block {
  /** False when the text had to shrink below a comfortable reading size or was cut. */
  comfortable: boolean;
}

/**
 * The review on a paper card: quote badge on the top edge, the text fitted to
 * the height on offer, then the author with stars and source beneath. The card
 * is only as tall as its content.
 */
function reviewCard(scene: Scene, review: Review, x: number, width: number, maxHeight: number): Card {
  const { ctx, u, fonts, palette } = scene;
  const tone = toneOn(scene, "paper");
  const pad = u * 4.4;
  const badgeR = u * 4.2;
  const inner = width - pad * 2;
  const padTop = pad + badgeR * 0.7; // clears the half of the quote badge that hangs into the card
  const starSize = u * 3.3;

  const author = fitText(ctx, review.author, { font: fonts.bodyBold, maxWidth: inner, maxHeight: Infinity, maxLines: 2, maxSize: u * 3.4, minSize: u * 2.8 });
  const starsWidth = starSize * 5 + starSize * 0.14 * 4;
  const source = fitText(ctx, sourceLabel(review.source), {
    font: fonts.body,
    maxWidth: inner - starsWidth - u * 2,
    maxHeight: starSize,
    maxLines: 1,
    maxSize: u * 2.9,
    minSize: u * 2.2,
  });
  const metaGap = u * 3.4;
  const starsGap = u * 1.7;
  const metaH = author.height + starsGap + starSize;

  const textRoom = maxHeight - padTop - metaGap - metaH - pad;
  // Small enough that a 420-character review still fits the narrow vertical-video column in the widest font.
  const minSize = u * 2.25;
  const text = fitText(ctx, review.text, {
    font: fonts.body,
    maxWidth: inner,
    maxHeight: textRoom,
    // Only a review too long for the smallest size is cut, and then at a word boundary.
    maxLines: Math.max(2, Math.floor(textRoom / (minSize * fonts.body.scale * fonts.body.leading))),
    maxSize: u * 5.2,
    minSize,
  });
  const height = padTop + text.height + metaGap + metaH + pad;

  return {
    gap: 0,
    height,
    comfortable: !text.truncated && text.size >= u * 3.1 * fonts.body.scale,
    draw: (y) => {
      const card: Rect = { x, y, w: width, h: height };
      withShadow(ctx, { color: rgba("#000000", 0.38), blur: u * 5, offsetY: u * 1.8 }, () => fillRoundRect(ctx, card, u * 3.4, palette.paper));
      withShadow(ctx, { color: rgba("#000000", 0.25), blur: u * 1.6, offsetY: u * 0.4 }, () => {
        ctx.beginPath();
        ctx.arc(x + pad + badgeR, y, badgeR, 0, Math.PI * 2);
        ctx.fillStyle = palette.accent;
        ctx.fill();
      });
      const glyph = badgeR * 0.96;
      quoteMark(ctx, x + pad + badgeR - glyph / 2, y - glyph * 0.46, glyph, palette.onAccent);

      const left = x + pad;
      let cursor = y + padTop;
      drawText(ctx, text, left, cursor, { color: tone.text });
      cursor += text.height + metaGap;
      drawText(ctx, author, left, cursor, { color: tone.text });
      cursor += author.height + starsGap;
      stars(ctx, left, cursor, starSize, Math.max(0, Math.min(5, review.rating)), tone.star, rgba(palette.ink, 0.16));
      drawText(ctx, source, left + starsWidth + u * 2, cursor + (starSize - source.capHeight) / 2, { color: tone.body });
    },
  };
}

interface Column {
  x: number;
  width: number;
  top: number;
  bottom: number;
}

/**
 * Card plus button in one column. The headline is a bonus line under the card:
 * it is kept only when it fits whole and the review itself still reads
 * comfortably beside it.
 */
function layoutColumn(scene: Scene, review: Review, column: Column): { card: Card; footer: Block[]; gap: number } {
  const { ctx, u, spec, fonts } = scene;
  const tone = toneOn(scene, "photo");
  const gap = u * 4.4;
  const room = column.bottom - column.top;
  const button = buttonBlock(scene, { x: column.x, width: column.width, height: u * 8.6, gap: u * 3.6, tone });
  const headline = fitText(ctx, spec.headline, {
    font: fonts.display,
    maxWidth: column.width,
    maxHeight: u * 17,
    maxLines: 3,
    maxSize: u * 6.2,
    minSize: u * 4.4,
    balance: true,
  });
  if (!headline.truncated) {
    const footer = [textBlock(scene, headline, { x: column.x, width: column.width, gap: 0, color: tone.text, accentColor: tone.accent, shadow: true }), button];
    const card = reviewCard(scene, review, column.x, column.width, room - gap - stackHeight(footer));
    if (card.comfortable) return { card, footer, gap };
  }
  return { card: reviewCard(scene, review, column.x, column.width, room - gap - button.height), footer: [button], gap };
}

/** Licence line pinned to the bottom of the column; returns the y where the content above must end. */
function drawLegal(scene: Scene, column: Column): number {
  const legal = legalBlock(scene, { x: column.x, width: column.width, color: "#ffffff" });
  if (!legal) return column.bottom;
  legal.draw(column.bottom - legal.height);
  return column.bottom - legal.height - legal.gap;
}

/** The job photo, sharp, in a rounded frame with a soft shadow. */
function framedPhoto(scene: Scene, frame: Rect): void {
  const { ctx, u } = scene;
  withShadow(ctx, { color: rgba("#000000", 0.35), blur: u * 4, offsetY: u * 1.4 }, () => fillRoundRect(ctx, frame, u * 3.4, "#000000"));
  photoFill(scene, 0, frame, { radius: u * 3.4 });
}

/**
 * One column: brand mark, an optional framed photo, the review card, the
 * button. A short review leaves room for the photo above the card; a long one
 * takes the column and the blurred backdrop alone carries the picture. On
 * vertical video the photo goes below the interface-safe box instead, where
 * nothing but picture may sit.
 */
function drawSingleColumn(scene: Scene, review: Review, area: Rect): void {
  const { W, H, u, safe, photos } = scene;
  darkBackdrop(scene, 0);
  brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: safe.w });
  const column: Column = { x: area.x, width: area.w, top: safe.y + u * 8.2 + u * 4.6, bottom: area.y + area.h };
  column.bottom = drawLegal(scene, column);
  const { card, footer, gap } = layoutColumn(scene, review, column);
  const group = card.height + gap + stackHeight(footer);
  const spare = column.bottom - column.top - group;

  const overlap = u * 6; // the card sits over the photo's lower edge so the two read as one unit
  const photoH = spare + overlap - u * 1.2;
  const story = shapeOf(scene) === "story";
  const photoAbove = photos.length > 0 && !story && photoH >= u * 26;
  if (photoAbove) framedPhoto(scene, { x: area.x, y: column.top, w: area.w, h: photoH });
  if (story && photos.length > 0) {
    const margin = u * 4.4;
    const top = safe.y + safe.h + margin;
    framedPhoto(scene, { x: margin, y: top, w: W - margin * 2, h: H - top - margin * 2 });
  }
  const cardY = photoAbove ? column.bottom - group : column.top + spare / 2;
  card.draw(cardY);
  drawStack(footer, cardY + card.height + gap);
}

/** 16:9: the job photo framed on the left, the review beside it. Without a photo the review takes the centre. */
function drawWide(scene: Scene, review: Review): void {
  const { u, safe, photos } = scene;
  darkBackdrop(scene, 0);
  const hasPhoto = photos.length > 0;
  const frame: Rect = { x: safe.x, y: safe.y, w: safe.w * 0.42, h: safe.h };
  const x = hasPhoto ? frame.x + frame.w + u * 6 : safe.x + safe.w * 0.19;
  const width = hasPhoto ? safe.x + safe.w - x : safe.w * 0.62;
  if (hasPhoto) framedPhoto(scene, frame);
  brandMark(scene, { x, y: safe.y, color: "#ffffff", maxWidth: width });
  const column: Column = { x, width, top: safe.y + u * 8.2 + u * 5.4, bottom: safe.y + safe.h };
  column.bottom = drawLegal(scene, column);
  const { card, footer, gap } = layoutColumn(scene, review, column);
  const cardY = column.top + (column.bottom - column.top - card.height - gap - stackHeight(footer)) / 2;
  card.draw(cardY);
  drawStack(footer, cardY + card.height + gap);
}

/**
 * A customer's own words as the ad. The review is quoted verbatim from the
 * spec; with no review there is nothing truthful to show, so the split layout
 * carries the copy instead (it keeps clear of the vertical-video buttons,
 * which the hero layout does not).
 */
export const reviewTemplate: ImageTemplate = {
  id: "review",
  photoCount: 1,
  needsBlur: true,
  draw(scene) {
    const { review } = scene.spec;
    if (!review) {
      splitTemplate.draw(scene);
      return;
    }
    if (shapeOf(scene) === "wide") drawWide(scene, review);
    else drawSingleColumn(scene, review, copyColumn(scene));
  },
};
