import "server-only";
import { rgba } from "@/lib/color";
import { clamp01, ease, lerp, progress } from "../anim";
import { withShadow } from "../draw";
import { animated, badge, photoBackground } from "../components";
import { LEAD, beatsFor, closeOut, cornerBrand, cornerBrandHeight, endCard, hook, hookSeconds, transition, videoScrims } from "./video-common";
import { offerPromoTemplate } from "./offer-promo";
import type { Scene, VideoTemplate } from "../types";

const LABELS = { before: "Before", after: "After", result: "The result" };
const PUSH_SECONDS = 0.5;
const HOOK_HEAD_START = 0.15;

/** One comparison. `before` is null when there is a single photo, which is then uncovered from a blurred copy of itself. */
interface Pair {
  before: number | null;
  after: number;
}

function pairsOf(photoCount: number): Pair[] {
  if (photoCount >= 4) return [{ before: 0, after: 1 }, { before: 2, after: 3 }];
  if (photoCount >= 2) return [{ before: 0, after: 1 }];
  return [{ before: null, after: 0 }];
}

/** One comparison on the timeline. Times are seconds from the start of the video. */
interface Reveal {
  pair: Pair;
  start: number;
  /** How long the "before" is held, and how long the divider then takes to cross the frame. */
  hold: number;
  wipe: number;
  /** When the next comparison or the closing card takes over. */
  end: number;
}

interface Timeline {
  reveals: Reveal[];
  total: number;
}

function timeline(scene: Pick<Scene, "photos" | "spec">, beat: number): Timeline {
  const pairs = pairsOf(scene.photos.length);
  const single = pairs[0].before === null;
  // The first "before" carries the hook, so it is held for as long as the headline takes to read.
  const hooked = beatsFor(hookSeconds(scene.spec, { subhead: false, min: 2.6, max: 3.8 }), beat);
  const hold = beatsFor(1.6, beat, { min: 2 });
  // With nothing to compare, the reveal itself is the show: the divider sweeps slowly.
  const wipe = beatsFor(single ? 2.4 : 1.6, beat, { min: 2 });
  const rest = beatsFor(1.6, beat, { min: 2 });
  const beats = pairs.map((_, i) => (i === 0 ? hooked : hold) + wipe + rest);
  const body = beats.reduce((sum, b) => sum + b, 0);
  const closing = closeOut(body, beat);
  // A stretched body lengthens the look at the last finished result.
  beats[beats.length - 1] += closing.bodyBeats - body;

  let at = 0;
  const reveals = pairs.map((pair, i): Reveal => {
    const start = at * beat;
    at += beats[i];
    return { pair, start, hold: (i === 0 ? hooked : hold) * beat, wipe: wipe * beat, end: at * beat };
  });
  return { reveals, total: closing.totalBeats * beat };
}

/** The comparison slider: a bright line with a round grip, as on before/after sliders people know from websites. */
function divider(scene: Scene, x: number): void {
  const { ctx, H, u, palette } = scene;
  const line = u * 0.7;
  const radius = u * 5;
  const cy = H * 0.42;
  withShadow(ctx, { color: rgba("#000000", 0.45), blur: u * 2.4 }, () => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x - line / 2, 0, line, H);
    ctx.beginPath();
    ctx.arc(x, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  });
  // Two chevrons pointing apart.
  ctx.save();
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = u * 0.75;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(x + side * radius * 0.22, cy - radius * 0.3);
    ctx.lineTo(x + side * radius * 0.52, cy);
    ctx.lineTo(x + side * radius * 0.22, cy + radius * 0.3);
    ctx.stroke();
  }
  ctx.restore();
}

/** Runs `fn` restricted to the part of the frame left (or right) of `x`. */
function clipSide(scene: Scene, x: number, side: "left" | "right", fn: () => void): void {
  const { ctx, W, H } = scene;
  ctx.save();
  ctx.beginPath();
  if (side === "left") ctx.rect(0, 0, x, H);
  else ctx.rect(x, 0, W - x, H);
  ctx.clip();
  fn();
  ctx.restore();
}

/** Where the divider is `local` seconds into a comparison: 0→1 progress, its x, and that x kept inside the frame. */
function sweep(scene: Scene, reveal: Reveal, local: number): { done: number; x: number; edge: number } {
  const done = progress(local, reveal.hold, reveal.wipe, ease.inOutCubic);
  const margin = scene.u * 7; // the grip starts and ends fully outside the frame
  const x = lerp(-margin, scene.W + margin, done);
  return { done, x, edge: Math.min(scene.W, Math.max(0, x)) };
}

/** The two photos of a comparison with the divider between them, `local` seconds in. */
function drawComparison(scene: Scene, reveal: Reveal, local: number): void {
  const { ctx, W, H, palette } = scene;
  const { pair } = reveal;
  const { done, x, edge } = sweep(scene, reveal, local);
  if (done < 1) {
    const drift = clamp01(local / (reveal.hold + reveal.wipe));
    if (pair.before === null) {
      photoBackground(scene, pair.after, { blurred: true, zoom: lerp(1.1, 1.14, drift) });
      ctx.fillStyle = rgba(palette.ink, 0.42);
      ctx.fillRect(0, 0, W, H);
    } else {
      photoBackground(scene, pair.before, { zoom: lerp(1.03, 1.09, drift) });
    }
  }
  if (done > 0) {
    // The "after" keeps drifting until whatever follows has covered it.
    const span = reveal.end - reveal.start + PUSH_SECONDS - reveal.hold;
    clipSide(scene, edge, "left", () => {
      photoBackground(scene, pair.after, { zoom: lerp(1.12, 1.03, clamp01((local - reveal.hold) / span)) });
    });
  }
  videoScrims(scene);
  if (done > 0 && done < 1) divider(scene, x);
}

/**
 * "Before" and "After" each sit on their own side under the brand mark and
 * are cut by the divider like the photos, so each label is only ever seen on
 * the photo it names. They are drawn in place, not moved with the photos, so
 * they never travel through the part of the frame that apps cover.
 */
function drawLabels(scene: Scene, reveal: Reveal, local: number, first: boolean): void {
  const { u, safe } = scene;
  const { pair } = reveal;
  const { done, edge } = sweep(scene, reveal, local);
  const size = u * 4.4;
  const y = safe.y + cornerBrandHeight(scene);
  if (pair.before !== null && done < 1) {
    // After a push the label waits until the incoming photo has covered its place. It grows from the edge it is
    // anchored to, so the overshoot of the pop stays inside the safe box.
    const p = progress(local, first ? 0.05 : 0.1, 0.45, ease.outBack);
    clipSide(scene, edge, "right", () => {
      animated(scene, { alpha: clamp01(p * 1.5), scale: 0.8 + 0.2 * p, origin: { x: safe.x + safe.w, y: y + size } }, () => {
        badge(scene, LABELS.before, { x: safe.x + safe.w, y, size, style: "dark", align: "right" });
      });
    });
  }
  if (done > 0) {
    // Gone before the next comparison or the closing card arrives.
    const out = progress(local, reveal.end - reveal.start - LEAD - 0.25, 0.25, ease.inCubic);
    clipSide(scene, edge, "left", () => {
      animated(scene, { alpha: 1 - out }, () => {
        badge(scene, pair.before === null ? LABELS.result : LABELS.after, { x: safe.x, y, size, style: "accent" });
      });
    });
  }
}

/**
 * Before-and-after reveal: the hook over the "before" photo, then a divider
 * sweeps across and uncovers the "after" (twice with four photos), then the
 * closing card.
 */
export const beforeAfterRevealTemplate: VideoTemplate = {
  id: "before_after_reveal",
  photoCount: 4,
  needsBlur: true,
  duration(scene, beat) {
    // Nothing to reveal without photos: the typographic promo carries the same copy.
    if (!scene.photos.length) return offerPromoTemplate.duration(scene, beat);
    return timeline(scene, beat).total;
  },
  draw(scene, t, total, beat) {
    if (!scene.photos.length) {
      offerPromoTemplate.draw(scene, t, total, beat);
      return;
    }
    const { reveals } = timeline(scene, beat);
    const last = reveals[reveals.length - 1];
    const endStart = last.end - LEAD;

    if (t < endStart + 0.5) {
      let k = 0;
      while (k < reveals.length - 1 && t >= reveals[k + 1].start - LEAD) k++;
      const current = reveals[k];
      if (k > 0) {
        const p = clamp01((t - (current.start - LEAD)) / PUSH_SECONDS);
        if (p < 1) drawComparison(scene, reveals[k - 1], t - reveals[k - 1].start);
        transition(scene, "push", p, () => drawComparison(scene, current, t - current.start));
      } else {
        drawComparison(scene, current, t);
      }
      drawLabels(scene, current, t - current.start, k === 0);
      cornerBrand(scene, progress(t, 0, 0.35) * (1 - progress(t, endStart, 0.2)));
      // The hook is already arriving on the very first frame and has left before the divider starts.
      hook(scene, t + HOOK_HEAD_START, (t - (reveals[0].hold - LEAD - 0.4)) / 0.35, { badge: true });
    }

    endCard(scene, t - endStart, last.pair.after);
  },
};
