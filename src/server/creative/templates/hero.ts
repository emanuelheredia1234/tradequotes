import "server-only";
import { rgba } from "@/lib/color";
import { drawText, fitText, scrim, type Rect, type TextLayout } from "../draw";
import { badge, brandMark, ctaButton, legalLine, legalLineHeight, photoBackground, ratingRow, trustRow } from "../components";
import type { ImageTemplate, Scene } from "../types";

export interface HeroLayout {
  wide: boolean;
  column: Rect;
  headline: TextLayout;
  subhead: TextLayout | null;
  top: number;
  badgeY: number | null;
  headlineY: number;
  subheadY: number;
  buttonY: number;
  buttonH: number;
  trustY: number;
  trustItems: string[];
  hasRating: boolean;
}

/**
 * Measures the hero text stack. Fixed elements (badge, sub-head, button, proof
 * row) are sized first and the headline gets whatever height is left, so the
 * stack can never run into the brand mark. When space is tight the optional
 * elements are dropped in order of importance.
 */
export function layoutHero(scene: Scene): HeroLayout {
  const { ctx, W, H, u, safe, spec, fonts, brand } = scene;
  const wide = W / H > 1.15;
  const column: Rect = wide ? { x: safe.x, y: safe.y, w: Math.min(safe.w * 0.64, W * 0.5), h: safe.h } : safe;
  const tall = H / W > 1.5;

  const brandRowH = u * 8.2;
  const ceiling = column.y + brandRowH + u * 5; // the stack starts below the brand mark
  const floor = column.y + column.h - legalLineHeight(scene); // the licence line sits at the very bottom
  const room = floor - ceiling;

  const buttonH = u * (wide ? 9.6 : 10.4);
  const hasRating = Boolean(brand.rating && brand.rating.value >= 4);
  let trustItems = brand.badges.slice(0, wide ? 2 : 3);
  let showRating = hasRating;
  let showBadge = Boolean(spec.badge);
  let subLines = spec.subhead ? (tall ? 3 : 2) : 0;
  const subSize = u * (wide ? 3.8 : 4.35);
  // Shrinks slightly before it would ever cut a sentence short.
  const measureSub = () =>
    subLines
      ? fitText(ctx, spec.subhead, {
          font: fonts.body,
          maxWidth: column.w * (wide ? 1 : 0.96),
          maxHeight: subSize * fonts.body.leading * subLines + subSize,
          maxLines: subLines,
          maxSize: subSize,
          minSize: subSize * 0.8,
        })
      : null;

  const gaps = { badge: u * 3.4, sub: u * 3.2, button: u * 4.6, trust: u * 3.6 };
  const badgeH = u * 6.15;
  const minHeadline = u * 15; // room for two readable lines
  let subhead = measureSub();
  const fixedHeight = () => {
    const trustH = showRating ? u * 4.4 : trustItems.length ? u * 5.4 : 0;
    return (showBadge ? badgeH + gaps.badge : 0) + (subhead ? subhead.height + gaps.sub : 0) + gaps.button + buttonH + (trustH ? trustH + gaps.trust : 0);
  };
  // Give up optional elements until the headline has enough room.
  if (room - fixedHeight() < minHeadline) {
    trustItems = [];
    showRating = false;
  }
  if (room - fixedHeight() < minHeadline && subLines > 1) {
    subLines = 1;
    subhead = measureSub();
  }
  if (room - fixedHeight() < minHeadline) showBadge = false;
  if (room - fixedHeight() < minHeadline) {
    subLines = 0;
    subhead = null;
  }

  const headline = fitText(ctx, spec.headline, {
    font: fonts.display,
    maxWidth: column.w,
    maxHeight: Math.max(u * 8, room - fixedHeight()),
    maxLines: 4,
    maxSize: u * (tall ? 15.5 : wide ? 11.5 : 13.6),
    minSize: u * 5.6,
    balance: true,
  });

  // Stack from the bottom of the safe area upwards.
  const trustH = showRating ? u * 4.4 : trustItems.length ? u * 5.4 : 0;
  let y = floor;
  const trustY = y - trustH;
  y = trustH ? trustY - gaps.trust : y;
  const buttonY = y - buttonH;
  y = buttonY - gaps.button;
  const subheadY = subhead ? y - subhead.height : y;
  y = subhead ? subheadY - gaps.sub : y;
  const headlineY = y - headline.height;
  y = headlineY;
  const badgeY = showBadge ? y - gaps.badge - badgeH : null;
  const top = badgeY ?? headlineY;
  return { wide, column, headline, subhead, top, badgeY, headlineY, subheadY, buttonY, buttonH, trustY, trustItems, hasRating: showRating };
}

/** Darkens the photo behind the text stack while leaving the rest of the picture clear. */
export function drawHeroScrim(scene: Scene, layout: HeroLayout, strength = 1): void {
  const { ctx, W, H, palette } = scene;
  if (layout.wide) {
    const columnEnd = (layout.column.x + layout.column.w) / W;
    scrim(ctx, { x: 0, y: 0, w: W, h: H }, { from: "left", color: palette.ink, strength: 0.84 * strength, reach: Math.min(1, columnEnd + 0.3), hold: 0.5 });
    scrim(ctx, { x: 0, y: 0, w: W, h: H * 0.3 }, { from: "top", color: palette.ink, strength: 0.3 * strength });
  } else {
    // Hold the dark tone from the bottom edge up to the top of the text, then let it melt into the photo.
    const fade = H * 0.24;
    const start = Math.max(0, layout.top - fade);
    const span = H - start;
    // Two layers: an even tone behind the whole text stack plus extra depth towards the bottom edge.
    scrim(ctx, { x: 0, y: start, w: W, h: span }, { from: "bottom", color: palette.ink, strength: 0.68 * strength, hold: Math.max(0, (span - fade * 1.25) / span) });
    scrim(ctx, { x: 0, y: start, w: W, h: span }, { from: "bottom", color: palette.ink, strength: 0.55 * strength, reach: 0.8 });
    scrim(ctx, { x: 0, y: 0, w: W, h: H * 0.24 }, { from: "top", color: palette.ink, strength: 0.46 * strength });
  }
}

/** Draws the text stack. `reveal` (0-1) per element drives the video animation; stills pass nothing. */
export function drawHeroContent(
  scene: Scene,
  layout: HeroLayout,
  reveal: { badge?: number; headline?: (row: number) => number; subhead?: number; button?: number; trust?: number } = {},
): void {
  const { ctx, u, spec, palette } = scene;
  const { column } = layout;
  const rise = u * 3.2;
  const shadow = { color: rgba("#000000", 0.5), blur: u * 2.2, offsetY: u * 0.3 };

  if (layout.badgeY !== null) {
    const a = reveal.badge ?? 1;
    ctx.save();
    ctx.globalAlpha *= a;
    ctx.translate(0, (1 - a) * rise);
    badge(scene, spec.badge, { x: column.x, y: layout.badgeY, style: "accent" });
    ctx.restore();
  }

  drawText(ctx, layout.headline, column.x, layout.headlineY, {
    color: "#ffffff",
    accentColor: palette.accentOnDark,
    shadow,
    rowTransform: reveal.headline ? (row) => ({ alpha: reveal.headline!(row), dy: (1 - reveal.headline!(row)) * rise }) : undefined,
  });

  if (layout.subhead) {
    const a = reveal.subhead ?? 1;
    drawText(ctx, layout.subhead, column.x, layout.subheadY + (1 - a) * rise, { color: rgba("#ffffff", 0.92), alpha: a, shadow });
  }

  const b = reveal.button ?? 1;
  ctx.save();
  ctx.globalAlpha *= b;
  ctx.translate(0, (1 - b) * rise);
  ctaButton(scene, spec.cta, { x: column.x, y: layout.buttonY, height: layout.buttonH, maxWidth: column.w, style: "accent" });
  ctx.restore();

  const tr = reveal.trust ?? 1;
  ctx.save();
  ctx.globalAlpha *= tr;
  if (layout.hasRating) ratingRow(scene, column.x, layout.trustY + u * 0.4, u * 3.5, "#ffffff");
  else if (layout.trustItems.length) trustRow(scene, layout.trustItems, { x: column.x, y: layout.trustY, w: column.w }, { color: "#ffffff", iconColor: palette.accentOnDark, maxRows: 1 });
  legalLine(scene, column.x, column.y + column.h - u * 2.2, "#ffffff");
  ctx.restore();
}

/** Full-bleed job photo with the offer stacked over a dark gradient: the workhorse ad. */
export const heroTemplate: ImageTemplate = {
  id: "hero",
  photoCount: 1,
  draw(scene) {
    const { safe } = scene;
    photoBackground(scene, 0);
    const layout = layoutHero(scene);
    drawHeroScrim(scene, layout);
    brandMark(scene, { x: safe.x, y: safe.y, color: "#ffffff", maxWidth: safe.w });
    drawHeroContent(scene, layout);
  },
};
