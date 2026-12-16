import "server-only";
import { rgba } from "@/lib/color";
import { clamp01, ease, lerp, progress } from "../anim";
import { cleanText, drawText, fitText, layoutText, quoteMark, stars, type Ctx, type TextLayout } from "../draw";
import { animated, copyColumn, photoBackground } from "../components";
import type { FontStyle } from "../fonts";
import { LEAD, READ_WPS, beatsFor, brandBackdrop, closeOut, cornerBrand, cornerBrandHeight, endCard, videoScrims, wordCount } from "./video-common";
import { showcaseTemplate } from "./showcase";
import type { Review } from "@/lib/types";
import type { Scene, VideoTemplate } from "../types";

/**
 * Longest stretch of a review shown at once. More than this does not fit the
 * text box at a size that reads on a phone, so longer reviews continue on
 * further pages instead of being shrunk or cut.
 */
const PAGE_CHARS = 190;

/** Lines appear a little ahead of the reader (upper half of the 5-10 words per second range); the hold is budgeted at READ_WPS. */
const REVEAL_WPS = 7.5;

const STAR_COLOR = "#fbbf24";
const CROSSFADE_SECONDS = 1;

type TimingScene = Pick<Scene, "photos" | "spec">;

/** The review to show, or null when the spec has none worth a video of its own. */
function reviewOf(scene: TimingScene): Review | null {
  const review = scene.spec.review;
  return review && cleanText(review.text) ? review : null;
}

/** Splits a review into pages of similar length at word boundaries. Every word is kept, in order. */
export function reviewPages(text: string): string[] {
  const words = cleanText(text).split(/\s+/).filter(Boolean);
  const length = words.reduce((sum, w) => sum + w.length + 1, 0);
  const count = Math.max(1, Math.ceil(length / PAGE_CHARS));
  const target = length / count;
  const pages: string[][] = [[]];
  let used = 0;
  for (const word of words) {
    const page = pages[pages.length - 1];
    // Move on once the running length passes this page's share, unless that would leave the last page empty.
    if (page.length && pages.length < count && used + (word.length + 1) / 2 > target * pages.length) pages.push([word]);
    else page.push(word);
    used += word.length + 1;
  }
  return pages.map((p) => p.join(" "));
}

function sourceLabel(source: string): string {
  switch (source.toLowerCase()) {
    case "google":
      return "Google review";
    case "facebook":
      return "Facebook review";
    case "yelp":
      return "Yelp review";
    default:
      return "Customer review";
  }
}

interface Page {
  text: string;
  words: number;
  /** Seconds from the start of the video. */
  start: number;
  end: number;
}

interface Timeline {
  pages: Page[];
  /** When the stars and then the author line arrive (on the last page). */
  starsAt: number;
  authorAt: number;
  endStart: number;
  total: number;
}

function timeline(review: Review, beat: number): Timeline {
  const texts = reviewPages(review.text);
  const wholeBeats = (seconds: number) => Math.ceil(seconds / beat - 1e-9);
  const pageBeats = texts.map((text) => wholeBeats(0.4 + wordCount(text) / READ_WPS));
  // Stars follow once the last line is up; the author line then holds for at least a second and a half.
  const lastWords = wordCount(texts[texts.length - 1]);
  const starsBeat = wholeBeats(lastWords / REVEAL_WPS);
  const last = texts.length - 1;
  pageBeats[last] = Math.max(pageBeats[last], starsBeat + 1 + beatsFor(1.5, beat, { min: 2 }));
  const body = pageBeats.reduce((sum, b) => sum + b, 0);
  const closing = closeOut(body, beat);
  // A stretched body lengthens the hold on the finished review.
  pageBeats[last] += closing.bodyBeats - body;

  // The review starts with the video: its first line is already arriving on the opening frame.
  const pages: Page[] = [];
  let at = 0;
  texts.forEach((text, i) => {
    pages.push({ text, words: wordCount(text), start: at * beat, end: (at + pageBeats[i]) * beat });
    at += pageBeats[i];
  });
  const lastStart = pages[last].start;
  return { pages, starsAt: lastStart + starsBeat * beat, authorAt: lastStart + (starsBeat + 1) * beat, endStart: closing.bodyBeats * beat, total: closing.totalBeats * beat };
}

/**
 * Lays out every page at one shared size: the largest at which the longest
 * page fits the box. Shrinks as far as it takes rather than dropping words.
 */
function fitPages(ctx: Ctx, pages: string[], opts: { font: FontStyle; maxWidth: number; maxHeight: number; maxSize: number }): TextLayout[] {
  let size = opts.maxSize;
  for (;;) {
    const layouts = pages.map((text) => layoutText(ctx, text, { font: opts.font, size, maxWidth: opts.maxWidth }));
    const fits = layouts.every((l) => l.height <= opts.maxHeight && l.lines.every((line) => line.length > 1 || line[0].width <= opts.maxWidth));
    if (fits || size <= opts.maxSize * 0.2) return layouts;
    size *= 0.95;
  }
}

/** Seconds after its page starts at which each row appears: paced by the words before it, snapped to half beats. */
function rowTimes(layout: TextLayout, beat: number): number[] {
  const half = beat / 2;
  let wordsBefore = 0;
  return layout.lines.map((line) => {
    const at = Math.round(wordsBefore / REVEAL_WPS / half) * half;
    wordsBefore += line.length;
    return at;
  });
}

/**
 * Review spotlight: a real customer review, quoted in full, appears line by
 * line over a darkened job photo, followed by its star rating and the
 * reviewer's name, then the closing card.
 */
export const reviewSpotlightTemplate: VideoTemplate = {
  id: "review_spotlight",
  // One photo per page of the review, and enough for the photo reel this falls back to.
  photoCount: 5,
  needsBlur: true,
  duration(scene, beat) {
    const review = reviewOf(scene);
    // Reviews are never made up: without a real one the photo reel runs instead.
    if (!review) return showcaseTemplate.duration(scene, beat);
    return timeline(review, beat).total;
  },
  draw(scene, t, total, beat) {
    const review = reviewOf(scene);
    if (!review) {
      showcaseTemplate.draw(scene, t, total, beat);
      return;
    }
    const { ctx, W, H, u, safe, fonts, palette, photos } = scene;
    const tl = timeline(review, beat);
    const endStart = tl.endStart - LEAD;
    const column = copyColumn(scene);
    const lastPage = tl.pages.length - 1;

    if (t < endStart + 0.5) {
      // ── Backdrop: one slow move per page, cross-faded between pages; a single photo keeps one continuous move ──
      let k = 0;
      while (k < lastPage && t >= tl.pages[k + 1].start - LEAD) k++;
      if (!photos.length) {
        brandBackdrop(scene, t * 0.3);
      } else {
        const shots = photos.length > 1 ? tl.pages.length : 1;
        const shotStart = (i: number) => (i === 0 ? 0 : tl.pages[i].start - LEAD);
        const shotEnd = (i: number) => (i === shots - 1 ? endStart + 0.5 : shotStart(i + 1) + CROSSFADE_SECONDS);
        const backdrop = (i: number) => {
          const local = clamp01((t - shotStart(i)) / (shotEnd(i) - shotStart(i)));
          photoBackground(scene, i, { zoom: lerp(1.04, 1.16, local), panX: (i % 2 ? -1 : 1) * lerp(-0.4, 0.4, local) });
        };
        const shot = Math.min(k, shots - 1);
        const fade = shot > 0 ? progress(t, shotStart(shot), CROSSFADE_SECONDS, ease.inOutSine) : 1;
        if (fade < 1) backdrop(shot - 1);
        animated(scene, { alpha: fade }, () => backdrop(shot));
      }
      ctx.fillStyle = rgba(palette.ink, 0.5);
      ctx.fillRect(0, 0, W, H);
      videoScrims(scene, 0.8);
      cornerBrand(scene, progress(t, 0, 0.35) * (1 - progress(t, endStart, 0.2)));

      // ── Layout: quote mark, text box, stars, author ──
      const markSize = u * 8.5;
      const starSize = u * 5.2;
      const author = cleanText(review.author);
      // A reviewer's name is shown whole: a long one gets smaller and then a second line rather than an ellipsis.
      const authorLine = author ? fitText(ctx, author, { font: fonts.bodyBold, maxWidth: column.w, maxHeight: u * 11, maxLines: 2, maxSize: u * 4.2, minSize: u * 3.3 }) : null;
      const authorHeight = authorLine ? authorLine.height - authorLine.descent : 0;
      const sourceLine = layoutText(ctx, sourceLabel(review.source), { font: fonts.body, size: u * 3.1, maxWidth: column.w, maxLines: 1 });
      const rating = Math.max(0, Math.min(5, review.rating));
      const gaps = { mark: u * 4, stars: u * 4.4, author: u * 3.4, source: u * 2.2 };
      const below = (rating ? gaps.stars + starSize : 0) + gaps.author + (authorLine ? authorHeight + gaps.source : 0) + sourceLine.capHeight + sourceLine.descent;
      const top = safe.y + cornerBrandHeight(scene);
      const room = safe.y + safe.h - top;
      const layouts = fitPages(ctx, tl.pages.map((p) => p.text), {
        font: fonts.bodyBold,
        maxWidth: column.w,
        maxHeight: room - markSize - gaps.mark - below,
        maxSize: u * 5.8,
      });
      const textH = Math.max(...layouts.map((l) => l.height));
      const blockTop = top + (room - (markSize + gaps.mark + textH + below)) * 0.45;
      const textY = blockTop + markSize + gaps.mark;

      // The whole quote has left before the closing card arrives, so its copy never shows through the review.
      const stay = 1 - progress(t, endStart - 0.3, 0.3, ease.inCubic);
      const pMark = progress(t, 0.05, 0.45, ease.outBack);
      animated(scene, { alpha: clamp01(pMark * 1.5) * stay, scale: 0.6 + 0.4 * pMark, origin: { x: column.x + markSize / 2, y: blockTop + markSize / 2 } }, () => {
        quoteMark(ctx, column.x, blockTop, markSize, palette.accentOnDark);
      });
      // Dots next to the quote mark show that a long review continues.
      if (tl.pages.length > 1) {
        const dot = u * 1.3;
        tl.pages.forEach((_, i) => {
          ctx.beginPath();
          ctx.arc(column.x + markSize + u * 3.4 + i * dot * 2.4, blockTop + markSize * 0.5, dot / 2, 0, Math.PI * 2);
          ctx.fillStyle = rgba("#ffffff", clamp01(pMark) * stay * (i === k ? 0.95 : 0.4));
          ctx.fill();
        });
      }

      // ── Text: the current page, line by line ──
      const page = tl.pages[k];
      const layout = layouts[k];
      const times = rowTimes(layout, beat);
      const pageOut = k < lastPage ? progress(t, page.end - LEAD - 0.3, 0.3, ease.inCubic) : 0;
      drawText(ctx, layout, column.x, textY, {
        color: "#ffffff",
        alpha: (1 - pageOut) * stay,
        shadow: { color: rgba("#000000", 0.45), blur: u * 2 },
        rowTransform: (row) => {
          const p = progress(t, page.start + times[row] - LEAD, 0.45, ease.outCubic);
          return { alpha: p, dy: (1 - p) * u * 2.6 };
        },
      });

      // ── Stars, then author and source, under the last page ──
      let y = textY + layouts[lastPage].height;
      if (rating) {
        y += gaps.stars;
        const step = starSize * 1.14;
        for (let i = 0; i < 5; i++) {
          const p = progress(t, tl.starsAt - LEAD + i * 0.07, 0.4, ease.outBack);
          if (p <= 0) continue;
          // Each star is cut out of the full row so half stars keep their exact fill.
          animated(scene, { alpha: clamp01(p * 1.6) * stay, scale: 0.3 + 0.7 * p, origin: { x: column.x + i * step + starSize / 2, y: y + starSize / 2 } }, () => {
            ctx.beginPath();
            ctx.rect(column.x + i * step - starSize * 0.07, y - starSize * 0.2, step, starSize * 1.4);
            ctx.clip();
            stars(ctx, column.x, y, starSize, rating, STAR_COLOR, rgba("#ffffff", 0.3));
          });
        }
        y += starSize;
      }
      y += gaps.author;
      const pAuthor = progress(t, tl.authorAt - LEAD, 0.5, ease.outCubic);
      // The name settles downwards into place: the block rests on the bottom edge of the safe box and must not rise from below it.
      animated(scene, { alpha: pAuthor * stay, dy: -(1 - pAuthor) * u * 2 }, () => {
        if (authorLine) {
          drawText(ctx, authorLine, column.x, y, { color: "#ffffff" });
          y += authorHeight + gaps.source;
        }
        drawText(ctx, sourceLine, column.x, y, { color: rgba("#ffffff", 0.8) });
      });
    }

    endCard(scene, t - endStart, photos.length > 1 ? lastPage : 0);
  },
};
