import "server-only";
import { rgba } from "@/lib/color";
import { clamp01, ease, progress } from "../anim";
import { drawText, fitText, layoutText, scrim } from "../draw";
import { animated, copyColumn } from "../components";
import { LEAD, READ_WPS, beatsFor, closeOut, cornerBrand, cornerBrandHeight, endCard, hook, inkTail, kenBurns, revealText, spreadBeats, transition, videoScrims, wordCount, type TransitionKind } from "./video-common";
import { showcaseTemplate } from "./showcase";
import type { Scene, VideoTemplate } from "../types";

const MAX_TIPS = 4;
const TRANSITIONS: TransitionKind[] = ["push", "zoom", "wipe"];
const TRANSITION_SECONDS = 0.5;
const HOOK_HEAD_START = 0.15;

type TimingScene = Pick<Scene, "photos" | "spec">;

function tipsOf(scene: TimingScene): string[] {
  return scene.spec.bullets.map((b) => b.trim()).filter(Boolean).slice(0, MAX_TIPS);
}

interface Timeline {
  tips: string[];
  /** Start of the intro and of each tip, plus the end-card start as the last entry. */
  starts: number[];
  total: number;
}

function timeline(scene: TimingScene, beat: number): Timeline {
  const tips = tipsOf(scene);
  const intro = beatsFor(1.2 + wordCount(scene.spec.headline) / READ_WPS, beat, { min: beatsFor(2.6, beat), step: 2 });
  // Each tip stays for its reading time; the cap keeps four wordy tips inside a 20-second video.
  const tipBeats = tips.map((tip) => beatsFor(Math.min(3, 0.9 + wordCount(tip) / READ_WPS), beat, { min: beatsFor(2, beat) }));
  const body = intro + tipBeats.reduce((sum, b) => sum + b, 0);
  const closing = closeOut(body, beat);
  // Beats the closing adds go to the tips, which are what the viewer came for.
  const added = spreadBeats(closing.bodyBeats - body, tips.length);
  const starts = [0, intro * beat];
  tipBeats.forEach((b, i) => starts.push(starts[starts.length - 1] + (b + added[i]) * beat));
  return { tips, starts, total: closing.totalBeats * beat };
}

/** Number in an accent disc, popping in on the beat. */
function numberBadge(scene: Scene, n: number, x: number, y: number, size: number, p: number): void {
  const { ctx, palette, fonts } = scene;
  animated(scene, { alpha: clamp01(p * 1.6), scale: 0.5 + 0.5 * p, origin: { x: x + size / 2, y: y + size / 2 } }, () => {
    ctx.beginPath();
    ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
    ctx.fillStyle = palette.accent;
    ctx.fill();
    const digit = layoutText(ctx, String(n), { font: { ...fonts.display, tracking: 0 }, size: size * 0.56, maxWidth: size, maxLines: 1 });
    drawText(ctx, digit, x + (size - digit.width) / 2, y + (size - digit.capHeight) / 2, { color: palette.onAccent });
  });
}

/**
 * Educational list: the headline as the hook, then one tip per shot with its
 * number, each over a different job photo and cut on the beat, then the
 * closing card. The headline stays on as a small title so a viewer who joins
 * late still knows what the list is about.
 */
export const tipsTemplate: VideoTemplate = {
  id: "tips",
  photoCount: 5,
  needsBlur: true,
  duration(scene, beat) {
    // A list needs items: without any, the photo reel carries the headline.
    if (!tipsOf(scene).length) return showcaseTemplate.duration(scene, beat);
    return timeline(scene, beat).total;
  },
  draw(scene, t, total, beat) {
    const { tips, starts } = timeline(scene, beat);
    if (!tips.length) {
      showcaseTemplate.draw(scene, t, total, beat);
      return;
    }
    const { ctx, W, H, u, safe, spec, fonts, palette, photos } = scene;
    const n = starts.length - 1; // shots: the intro and one per tip
    const endStart = starts[n] - LEAD;
    const column = copyColumn(scene);

    let k = 0;
    while (k < n - 1 && t >= starts[k + 1] - LEAD) k++;
    const photoIndex = (i: number) => (photos.length ? i % photos.length : 0);
    const drawShot = (i: number) => kenBurns(scene, photoIndex(i), (t - starts[i]) / (starts[i + 1] - starts[i]), i + (photos.length < 3 ? Math.floor(i / Math.max(1, photos.length)) : 0));

    if (t < endStart + 0.5) {
      if (k > 0) {
        const p = clamp01((t - (starts[k] - LEAD)) / TRANSITION_SECONDS);
        if (p < 1) drawShot(k - 1);
        transition(scene, TRANSITIONS[(k - 1 + spec.seed) % TRANSITIONS.length], p, () => drawShot(k));
      } else {
        drawShot(0);
      }
      videoScrims(scene);
      // The list is the content and the photos are its backdrop: once the tips start the photo is dimmed as a whole, so the
      // small title at the top reads on a bright ceiling or sky, with one more shade sized for the tallest tip, which stays
      // put while the tips change in front of it.
      const badgeSize = u * 10.5;
      const gap = u * 3.6;
      const texts = tips.map((tip) => fitText(ctx, tip, { font: fonts.display, maxWidth: column.w, maxHeight: u * 40, maxLines: 4, maxSize: u * 10.5, minSize: u * 4.4, balance: true }));
      const tallest = Math.max(...texts.map((l) => l.height + inkTail(l) - l.descent)) + gap + badgeSize;
      const shadeTop = safe.y + safe.h - tallest - H * 0.14;
      animated(scene, { alpha: progress(t, starts[1] - LEAD, 0.4) }, () => {
        ctx.fillStyle = rgba(palette.ink, 0.4);
        ctx.fillRect(0, 0, W, H);
        scrim(ctx, { x: 0, y: shadeTop, w: W, h: H - shadeTop }, { from: "bottom", color: palette.ink, strength: 0.45, hold: 0.5 });
      });

      // Small title above the list.
      const title = fitText(ctx, spec.headline, { font: fonts.bodyBold, maxWidth: safe.w, maxHeight: u * 12, maxLines: 2, maxSize: u * 3.7, minSize: u * 3, balance: true });
      const titleIn = title.truncated ? 0 : progress(t, starts[1] + 0.1, 0.5);
      cornerBrand(scene, progress(t, 0, 0.35) * (1 - progress(t, endStart, 0.2)));

      hook(scene, t + HOOK_HEAD_START, (t - (starts[1] - LEAD - 0.4)) / 0.35, { badge: true });

      if (titleIn > 0) {
        drawText(ctx, title, safe.x, safe.y + cornerBrandHeight(scene) + (1 - titleIn) * u * 2, {
          color: rgba("#ffffff", 0.94),
          alpha: titleIn * (1 - progress(t, endStart, 0.2)),
          shadow: { color: rgba("#000000", 0.55), blur: u * 2 },
        });
      }

      if (k >= 1) {
        const local = t - starts[k];
        const length = starts[k + 1] - starts[k];
        const exit = clamp01((local - (length - LEAD - 0.34)) / 0.28);
        const text = texts[k - 1];
        // The tip rests on the bottom edge of the safe box; an all-caps one keeps its comma tails inside it too.
        const top = safe.y + safe.h - (inkTail(text) - text.descent) - text.height - gap - badgeSize;
        animated(scene, { alpha: 1 - ease.inCubic(exit) }, () => {
          numberBadge(scene, k, column.x, top, badgeSize, progress(local, 0, 0.4, ease.outBack));
        });
        // Rows rise from behind a mask and sink back behind it, so they never dip below the safe box on the way in or out.
        revealText(ctx, text, column.x, top + badgeSize + gap, {
          color: "#ffffff",
          accentColor: palette.accentOnDark,
          shadow: { color: rgba("#000000", 0.5), blur: u * 2.4, offsetY: u * 0.3 },
          enter: (row) => progress(local, 0.1 + row * 0.09, 0.5, ease.outExpo),
          exit,
        });
      }
    }

    endCard(scene, t - endStart, photoIndex(n - 1));
  },
};
