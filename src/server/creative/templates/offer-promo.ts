import "server-only";
import { clamp01, ease, lerp, progress } from "../anim";
import { drawText, fitText, scrim, withClip, type Rect, type TextLayout } from "../draw";
import { animated, badge, copyColumn, photoBackground, photoCard, toneOn, trustRow } from "../components";
import { LEAD, READ_WPS, beatsFor, brandBackdrop, closeOut, cornerBrand, cornerBrandHeight, endCard, inkTail, revealText, spreadBeats, wordCount } from "./video-common";
import type { Scene, VideoTemplate } from "../types";

const MAX_CARDS = 3;

interface Timeline {
  /** Seconds at which the headline leaves and the photo cards and sub-head take over. */
  proofStart: number;
  /** Seconds, relative to `proofStart`, at which each photo card lands, and at which the sub-head follows the last one. */
  cardAt: number[];
  subAt: number;
  endStart: number;
  total: number;
}

function timeline(scene: Pick<Scene, "photos" | "spec">, beat: number): Timeline {
  const { spec } = scene;
  const cards = Math.min(MAX_CARDS, scene.photos.length);
  // Up to four lines land on consecutive beats, then the headline holds for its reading time.
  const hookBeats = beatsFor(Math.min(4.6, Math.max(3.4, 2.2 + wordCount(spec.headline) / READ_WPS)), beat, { step: 2 });
  const subWords = wordCount(spec.subhead);
  const subBeats = cards || subWords ? beatsFor(0.6 + subWords / READ_WPS, beat, { min: 2 }) : 0;
  const body = hookBeats + cards + subBeats;
  const closing = closeOut(body, beat);
  // Beats the closing adds give each photo longer to itself before the next one lands. Without photos they lengthen
  // the hold on the sub-head or, when there is none either, on the headline.
  const alone = spreadBeats(cards ? closing.bodyBeats - body : 0, cards).map((added) => 1 + added);
  const cardAt = alone.map((_, i) => alone.slice(0, i).reduce((sum, b) => sum + b, 0) * beat);
  const proofStart = cards || subBeats ? hookBeats : closing.bodyBeats;
  return { proofStart: proofStart * beat, cardAt, subAt: alone.reduce((sum, b) => sum + b, 0) * beat, endStart: closing.bodyBeats * beat, total: closing.totalBeats * beat };
}

/**
 * Where each photo card lands: offsets as fractions of the card area and a tilt
 * in degrees. Cards are dealt onto one pile, so every photo is seen large and
 * the earlier ones stay visible around the edges.
 */
const PILE: { dx: number; dy: number; tilt: number }[] = [
  { dx: -0.05, dy: -0.045, tilt: -4 },
  { dx: 0.05, dy: 0.01, tilt: 3.2 },
  { dx: -0.01, dy: 0.05, tilt: -1.4 },
];

/** Draws the headline one row at a time, each row rising out of a mask on its own beat. */
function kineticHeadline(scene: Scene, layout: TextLayout, x: number, y: number, t: number, beat: number, exit: number, colors: { text: string; accent: string }): void {
  const { ctx, u } = scene;
  // Five-line headlines step faster so the last row still lands inside the first two seconds.
  const step = layout.lines.length > 4 ? beat / 2 : beat;
  layout.lines.forEach((_, row) => {
    const p = progress(t, row * step - LEAD, 0.42, ease.outExpo);
    const out = ease.inCubic(clamp01(exit * 1.6 - row * 0.15));
    if (p <= 0 || out >= 1) return;
    const top = y + row * layout.advance;
    // The mask is the row's own box: tall enough for ascenders and accents, closed just below the descenders and comma tails.
    const mask: Rect = { x: x - u, y: top - layout.size * 0.24, w: layout.width + u * 2, h: layout.size * 0.24 + layout.capHeight + inkTail(layout) };
    withClip(ctx, mask, 0, () => {
      drawText(ctx, layout, x, y, {
        color: colors.text,
        accentColor: colors.accent,
        rowTransform: (r) => (r === row ? { alpha: 1 - out, dy: (1 - p) * mask.h - out * mask.h * 0.6 } : { alpha: 0 }),
      });
    });
  });
}

/**
 * Offer promo: the headline lands line by line on the beat over the brand
 * colour, then photos of the work pop in with the sub-head, then the closing
 * card. Needs no photos at all, so it is also the fallback for photo templates.
 */
export const offerPromoTemplate: VideoTemplate = {
  id: "offer_promo",
  photoCount: MAX_CARDS,
  duration(scene, beat) {
    return timeline(scene, beat).total;
  },
  draw(scene, t, _total, beat) {
    const { ctx, W, H, u, safe, spec, fonts, palette, photos } = scene;
    const tl = timeline(scene, beat);
    const endStart = tl.endStart - LEAD;
    const column = copyColumn(scene);
    const tone = toneOn(scene, "primary");
    const cards = Math.min(MAX_CARDS, photos.length);
    const bodyTop = safe.y + cornerBrandHeight(scene);

    if (t < endStart + 0.5) {
      brandBackdrop(scene, t * 0.35);
      if (photos.length) {
        // A job photo, soaked in the brand colour, fills the part of the frame that apps cover with their own controls.
        animated(scene, { alpha: 0.3 * (1 - progress(t, tl.proofStart - LEAD - 0.3, 0.5)) }, () => {
          photoBackground(scene, 0, { zoom: lerp(1.05, 1.14, clamp01(t / tl.proofStart)) });
        });
        scrim(ctx, { x: 0, y: 0, w: W, h: H }, { from: "top", color: palette.primary, strength: 1, reach: 0.86, hold: 0.52 });
      }
      cornerBrand(scene, progress(t, 0, 0.35) * (1 - progress(t, endStart, 0.2)), "primary");

      // ── Headline ──
      const hookExit = clamp01((t - (tl.proofStart - LEAD - 0.32)) / 0.32);
      if (hookExit < 1) {
        const badgeSize = u * 3.3;
        const badgeH = spec.badge ? badgeSize * 2.05 + u * 4 : 0;
        // All-caps faces are measured without descenders, so the room keeps a strip free for the tails of Q and commas on the last row.
        const room = safe.y + safe.h - bodyTop - u * 2.4;
        const headline = fitText(ctx, spec.headline, {
          font: fonts.display,
          maxWidth: column.w,
          maxHeight: room - badgeH,
          maxLines: 5,
          maxSize: u * 17,
          minSize: u * 4.6,
          balance: true,
        });
        let y = bodyTop + (room - badgeH - headline.height) * 0.46;
        if (spec.badge) {
          const p = progress(t, 0.05, 0.45, ease.outBack);
          animated(scene, { alpha: clamp01(p * 1.5) * (1 - hookExit), scale: 0.8 + 0.2 * p, origin: { x: column.x + u * 9, y: y + badgeSize } }, () => {
            badge(scene, spec.badge, { x: column.x, y, size: badgeSize, style: tone.badge });
          });
          y += badgeH;
        }
        // The first row is already rising on the opening frame.
        kineticHeadline(scene, headline, column.x, y, t + LEAD + 0.05, beat, hookExit, { text: tone.text, accent: tone.accent });
      }

      // ── Photos and sub-head ──
      const local = t - tl.proofStart;
      // They leave before the closing card arrives, so its copy never shows through theirs.
      const proofExit = clamp01((t - (endStart - 0.3)) / 0.3);
      if (local > -LEAD && proofExit < 1) {
        const proofAlpha = 1 - ease.inCubic(proofExit);
        const sub = spec.subhead
          ? fitText(ctx, spec.subhead, {
              font: fonts.bodyBold,
              maxWidth: column.w,
              maxHeight: cards ? u * 21 : (safe.y + safe.h - bodyTop) * 0.6,
              maxLines: cards ? 4 : 6,
              maxSize: u * (cards ? 5 : 7),
              minSize: u * 3.4,
              balance: !cards,
            })
          : null;
        const trust = cards ? [] : scene.brand.badges.slice(0, 3);
        const trustH = trust.length ? u * 9 : 0;
        const subH = sub ? sub.height : 0;
        // With photos the sub-head sits under the cards; without, it takes the middle of the column.
        const subY = cards ? safe.y + safe.h - subH : bodyTop + (safe.y + safe.h - bodyTop - subH - trustH) * 0.42;

        if (cards) {
          // Photos may run a little past the safe box sideways; only text has to stay inside it.
          const area: Rect = { x: safe.x - u * 2, y: bodyTop, w: safe.w + u * 4, h: subY - (sub ? u * 5.5 : 0) - bodyTop };
          const w = area.w * 0.86;
          const h = area.h * 0.84;
          for (let i = 0; i < cards; i++) {
            const p = progress(local, tl.cardAt[i] - LEAD, 0.5, ease.outBack);
            if (p <= 0) continue;
            // A single photo sits straight in the middle; a pile fans out around it.
            const slot = cards === 1 ? { dx: 0, dy: 0, tilt: -1.5 } : PILE[i];
            // Cards keep drifting a little after they land, so the frame never freezes.
            const settle = clamp01((local - tl.cardAt[i]) / 5);
            const side = i % 2 ? 1 : -1;
            ctx.save();
            ctx.globalAlpha *= clamp01(p * 1.6) * proofAlpha;
            ctx.translate(area.x + area.w * (0.5 + slot.dx), area.y + area.h * (0.5 + slot.dy) + (1 - clamp01(p)) * u * 8);
            ctx.rotate(((slot.tilt + (1 - p) * side * 9 + settle * side * 0.8) * Math.PI) / 180);
            ctx.scale(lerp(0.72, 1, p), lerp(0.72, 1, p));
            photoCard(scene, i, { x: -w / 2, y: -h / 2, w, h }, { border: u * 1, radius: u * 2.4, zoom: lerp(1.04, 1.12, settle) });
            ctx.restore();
          }
        }
        if (sub) {
          // Rows rise from behind a mask, so a sub-head that rests on the bottom edge of the safe box never dips below it.
          revealText(ctx, sub, column.x, subY, {
            color: tone.text,
            accentColor: tone.accent,
            enter: (row) => progress(local, tl.subAt - LEAD + row * 0.07, 0.5, ease.outExpo),
            exit: proofExit,
          });
        }
        if (trust.length) {
          animated(scene, { alpha: progress(local, tl.subAt + beat - LEAD, 0.5) * proofAlpha }, () => {
            trustRow(scene, trust, { x: column.x, y: subY + subH + u * 4, w: column.w }, { size: u * 3, color: tone.text, iconColor: tone.accent, maxRows: 2 });
          });
        }
      }
    }

    // The closing card stays on the brand colour, so the video ends in the same world it began in.
    endCard(scene, t - endStart, null);
  },
};
