import "server-only";
import { darken, lighten, rgba } from "@/lib/color";
import { clamp01, ease, lerp, progress } from "../anim";
import { cleanText, cover, drawText, fillRoundRect, fitText, layoutText, scrim, withClip, type Ctx, type DrawTextOptions, type Rect, type TextLayout } from "../draw";
import { animated, badge, brandMark, copyColumn, ctaButton, legalBlock, photoBackground, ratingRow, trustRow, type Block } from "../components";
import type { FontStyle } from "../fonts";
import type { Scene } from "../types";

// ───────────────────────────── Timing ─────────────────────────────

/** Transitions start this long before the beat so that the cut itself lands on it. */
export const LEAD = 0.1;

/**
 * Reading speed the hold times are budgeted for. TikTok recommends showing
 * 5-10 words per second; the slow end of that range leaves room for viewers
 * who start reading late.
 */
export const READ_WPS = 5;

/** Shortest video the templates produce; shorter clips read as a glitch in a feed. */
const MIN_SECONDS = 10;

/** Time the closing card takes to assemble: logo, headline, button, address, then proof. */
const END_CARD_BUILD = 1.3;

/** Time the finished closing card stays up, so the offer, the button and the address can be read and typed. */
const END_CARD_HOLD = 2.5;

/**
 * Most words a hook carries. With more, the sub-head waits for the closing
 * card: an opening that takes five seconds to read is scrolled past.
 */
const HOOK_MAX_WORDS = 24;

/** Words as a viewer reads them: emphasis stars and emoji do not count. */
export function wordCount(text: string): number {
  return cleanText(text).replace(/\*/g, "").split(/\s+/).filter(Boolean).length;
}

/** Whether the hook shows the sub-head under the headline: only when the two together stay a quick read. */
export function hookHasSubhead(spec: Pick<Scene["spec"], "headline" | "subhead">): boolean {
  const words = wordCount(spec.subhead);
  return words > 0 && wordCount(spec.headline) + words <= HOOK_MAX_WORDS;
}

/**
 * Seconds a hook stays up: about a second to arrive, then its reading time a
 * little above the base speed (the same words come back on the closing card),
 * within limits that keep the opening moving.
 */
export function hookSeconds(spec: Pick<Scene["spec"], "headline" | "subhead">, opts: { subhead: boolean; min: number; max: number }): number {
  const words = wordCount(spec.headline) + (opts.subhead && hookHasSubhead(spec) ? wordCount(spec.subhead) : 0);
  return Math.min(opts.max, Math.max(opts.min, 1 + words / (READ_WPS * 1.3)));
}

/** Whole number of beats closest to `seconds`, in multiples of `step` and never fewer than `min`. */
export function beatsFor(seconds: number, beat: number, opts: { min?: number; step?: number } = {}): number {
  const step = opts.step ?? 1;
  return Math.max(opts.min ?? step, Math.round(seconds / beat / step) * step);
}

export interface Closing {
  /** Beats before the closing card: at least the beats asked for, plus what rounding and the minimum length add. */
  bodyBeats: number;
  endBeats: number;
  totalBeats: number;
}

/**
 * Sizes the closing card for a body of `bodyBeats`. The card gets the time it
 * takes to assemble and be read, and no more: a longer one only loses viewers.
 * The total is rounded up to a whole bar so the soundtrack's final, resolving
 * bar ends with the picture, and is never shorter than the minimum length.
 * The beats this adds go to the body; templates spread them over their shots
 * or give them to the hold that gains most.
 */
export function closeOut(bodyBeats: number, beat: number): Closing {
  const end = Math.ceil((END_CARD_BUILD + END_CARD_HOLD) / beat - 1e-9);
  const least = Math.max(bodyBeats + end, Math.ceil(MIN_SECONDS / beat - 1e-9));
  const total = Math.ceil(least / 4) * 4;
  return { bodyBeats: total - end, endBeats: end, totalBeats: total };
}

/** Shares `extra` beats among `count` holds as evenly as whole beats allow, the first ones taking the odd beats. */
export function spreadBeats(extra: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => Math.floor(extra / count) + (i < extra % count ? 1 : 0));
}

// ───────────────────────────── Backgrounds ─────────────────────────────

/**
 * Brand-coloured backdrop with two large, slowly drifting tints, so a frame
 * without a photo still has depth and movement. `phase` advances with time.
 */
export function brandBackdrop(scene: Scene, phase: number, variant = 0): void {
  const { ctx, W, H, palette } = scene;
  const g = ctx.createLinearGradient(0, 0, W * 0.6, H);
  g.addColorStop(0, lighten(palette.primary, 0.04));
  g.addColorStop(0.55, palette.primary);
  g.addColorStop(1, darken(palette.primary, 0.3));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const offset = variant * 1.7;
  const discs = [
    { x: 0.86 + 0.07 * Math.sin(phase * 0.9 + offset), y: 0.2 + 0.05 * Math.cos(phase * 0.7 + offset), r: 0.62, color: lighten(palette.primary, 0.16), alpha: 0.5 },
    { x: 0.08 + 0.08 * Math.cos(phase * 0.6 + offset), y: 0.74 + 0.05 * Math.sin(phase * 0.8 + offset), r: 0.78, color: darken(palette.primary, 0.42), alpha: 0.42 },
  ];
  for (const d of discs) {
    const radial = ctx.createRadialGradient(d.x * W, d.y * H, 0, d.x * W, d.y * H, d.r * W);
    radial.addColorStop(0, rgba(d.color, d.alpha));
    radial.addColorStop(1, rgba(d.color, 0));
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, W, H);
  }
}

/**
 * Furthest the camera travels across one shot, as a share of the frame. A
 * landscape photo behind a vertical frame has far more slack than the frame is
 * wide, so a pan sized by the slack alone would whip across the room in two
 * seconds instead of drifting.
 */
const MAX_PAN = { x: 0.18, y: 0.1 };

/** A slow zoom/pan over the photo. `local` runs 0→1 across the shot and may overshoot during transitions. */
export function kenBurns(scene: Scene, index: number, local: number, variant: number): void {
  const { photos, W, H } = scene;
  if (!photos.length) {
    brandBackdrop(scene, local * 1.4, variant);
    return;
  }
  const zoomIn = variant % 2 === 0;
  const zoom = zoomIn ? lerp(1.05, 1.17, local) : lerp(1.17, 1.05, local);
  // Pan amplitudes as `cover` measures them (a share of the slack), capped so the travel stays a gentle drift.
  const { image } = photos[index % photos.length];
  const scale = Math.max(W / image.width, H / image.height) * 1.11;
  const reach = (wanted: number, slack: number, frame: number) => (slack > 1 ? Math.min(wanted, frame / slack) : wanted);
  const ax = reach(0.55, image.width * scale - W, MAX_PAN.x * W);
  const ay = reach(0.2, image.height * scale - H, MAX_PAN.y * H);
  const direction = variant % 4 < 2 ? 1 : -1;
  photoBackground(scene, index, { zoom: Math.max(1.01, zoom), panX: direction * lerp(-ax, ax, local), panY: (variant % 3 === 0 ? -1 : 1) * lerp(-ay, ay, local) });
}

/** Gradients that keep the brand mark and captions readable over any photo. */
export function videoScrims(scene: Scene, strength = 1): void {
  const { ctx, W, H, palette } = scene;
  scrim(ctx, { x: 0, y: 0, w: W, h: H * 0.3 }, { from: "top", color: palette.ink, strength: 0.6 * strength });
  scrim(ctx, { x: 0, y: H * 0.52, w: W, h: H * 0.48 }, { from: "bottom", color: palette.ink, strength: 0.72 * strength });
}

export type TransitionKind = "push" | "wipe" | "zoom";

/**
 * Draws the incoming shot over the outgoing one. `p` is the 0→1 progress of the
 * transition; `drawIncoming` paints the full new frame.
 */
export function transition(scene: Scene, kind: TransitionKind, p: number, drawIncoming: () => void): void {
  const { ctx, W, H, palette } = scene;
  if (p <= 0) return;
  if (p >= 1) {
    drawIncoming();
    return;
  }
  if (kind === "push") {
    const e = ease.outExpo(p);
    ctx.fillStyle = rgba("#000000", 0.35 * e);
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.translate((1 - e) * W, 0);
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();
    drawIncoming();
    ctx.restore();
    // Soft shadow on the leading edge gives the incoming shot some depth.
    const edge = (1 - e) * W;
    const g = ctx.createLinearGradient(edge - W * 0.06, 0, edge, 0);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(1, rgba("#000000", 0.35 * (1 - e)));
    ctx.fillStyle = g;
    ctx.fillRect(edge - W * 0.06, 0, W * 0.06, H);
  } else if (kind === "wipe") {
    const e = ease.inOutCubic(p);
    const y = H * (1 - e);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y, W, H - y);
    ctx.clip();
    drawIncoming();
    ctx.restore();
    // Accent bar riding the wipe edge.
    const bar = H * 0.012 * Math.sin(Math.PI * p);
    ctx.fillStyle = palette.accent;
    ctx.fillRect(0, y - bar, W, bar);
  } else {
    const e = ease.outCubic(p);
    ctx.save();
    ctx.globalAlpha = e;
    ctx.translate(W / 2, H / 2);
    const s = lerp(1.14, 1, e);
    ctx.scale(s, s);
    ctx.translate(-W / 2, -H / 2);
    drawIncoming();
    ctx.restore();
  }
}

// ───────────────────────────── Text in motion ─────────────────────────────

export interface RevealOptions extends Omit<DrawTextOptions, "rows" | "rowTransform"> {
  /** 0→1 entrance of each row. */
  enter: (row: number) => number;
  /** 0→1 exit of the whole block. */
  exit?: number;
}

/**
 * Space below the baseline that a row's ink can reach. All-caps faces are laid
 * out without descenders, but their commas and Q tails still hang below the line.
 */
export function inkTail(layout: TextLayout): number {
  return Math.max(layout.descent, layout.size * 0.14);
}

/**
 * One line that has to be shown whole, such as a web address: it cannot wrap
 * or end in an ellipsis, so when it is too wide at `size` it shrinks by
 * exactly as much as it takes to fit.
 */
export function fitLine(ctx: Ctx, text: string, opts: { font: FontStyle; size: number; maxWidth: number }): TextLayout {
  const layout = layoutText(ctx, text, { font: opts.font, size: opts.size, maxWidth: Infinity, maxLines: 1 });
  if (layout.width <= opts.maxWidth) return layout;
  // Glyph advances and letter spacing both scale with the size; the margin covers sub-pixel rounding.
  return layoutText(ctx, text, { font: opts.font, size: opts.size * (opts.maxWidth / layout.width) * 0.995, maxWidth: Infinity, maxLines: 1 });
}

/**
 * Draws a text block whose rows rise into place from behind a mask on their
 * own baseline, and sink back behind it on the way out. A row is never drawn
 * outside the box it rests in, so a block that fits the safe area stays inside
 * it while it moves. Rows at rest are drawn unmasked, with their full shadow.
 */
export function revealText(ctx: Ctx, layout: TextLayout, x: number, y: number, opts: RevealOptions): void {
  const { enter, exit: exitProgress = 0, ...text } = opts;
  const exit = ease.inCubic(clamp01(exitProgress));
  if (exit >= 1) return;
  const travel = layout.capHeight + inkTail(layout);
  const width = opts.boxWidth ?? layout.width;
  layout.lines.forEach((_, row) => {
    const p = clamp01(enter(row));
    if (p <= 0) return;
    const only = (dy: number, alpha: number) => (r: number) => (r === row ? { dy, alpha } : { alpha: 0 });
    if (p >= 1 && exit <= 0) {
      drawText(ctx, layout, x, y, { ...text, rowTransform: only(0, 1) });
      return;
    }
    const top = y + row * layout.advance;
    const mask: Rect = { x: x - layout.size, y: top - layout.size, w: width + layout.size * 2, h: layout.size + travel };
    withClip(ctx, mask, 0, () => {
      drawText(ctx, layout, x, y, { ...text, rowTransform: only((1 - p) * travel + exit * travel * 0.5, Math.min(1, p * 2.5) * (1 - exit)) });
    });
  });
}

// ───────────────────────────── Overlays ─────────────────────────────

/**
 * Brand mark in the top-left corner of the safe box, shown through the body of
 * a video. On the brand colour the monogram tile (drawn in that same colour
 * when there is no logo) gets a light rim so it does not disappear.
 */
export function cornerBrand(scene: Scene, alpha: number, surface: "photo" | "primary" = "photo"): void {
  const { ctx, u, safe, palette } = scene;
  const height = u * 9;
  // The rim sits inside the safe box too, so the tile moves in by its width.
  const rim = surface === "primary" && !scene.logo ? u * 0.35 : 0;
  animated(scene, { alpha }, () => {
    if (rim) fillRoundRect(ctx, { x: safe.x, y: safe.y, w: height + rim * 2, h: height + rim * 2 }, height * 0.24 + rim, rgba(palette.onPrimary, 0.9));
    brandMark(scene, { x: safe.x + rim, y: safe.y + rim, height, color: surface === "primary" ? palette.onPrimary : "#ffffff", maxWidth: safe.w - rim });
  });
}

/** Height of the corner brand mark plus the clearance text keeps below it. */
export function cornerBrandHeight(scene: Pick<Scene, "u">): number {
  return scene.u * 13.5;
}

/**
 * Lower-third caption: an accent tick, then a dark pill that opens to the right
 * and uncovers a short label. A long caption first gets smaller and then takes
 * a second line, growing the pill upwards from the bottom of the safe box.
 * `p` is the 0→1 entrance, `out` the 0→1 exit.
 */
export function captionChip(scene: Scene, text: string, p: number, out: number): void {
  if (!text || p <= 0 || out >= 1) return;
  const { ctx, u, safe, fonts, palette } = scene;
  const column = copyColumn(scene);
  const size = u * 3.9;
  const padX = size * 0.9;
  const bar = size * 0.42;
  const radius = size * 0.55;
  const fit = { font: fonts.label2, maxWidth: column.w - padX * 2 - bar, maxHeight: size * 4, maxSize: size, minSize: u * 3.2 };
  const oneLine = fitText(ctx, text, { ...fit, maxLines: 1 });
  const layout = oneLine.truncated ? fitText(ctx, text, { ...fit, maxLines: 2, balance: true }) : oneLine;
  const textHeight = layout.capHeight + (layout.lines.length - 1) * layout.advance;
  const h = size * 2.5 + textHeight - layout.capHeight;
  const w = layout.width + padX * 2 + bar;
  const x = column.x;
  const y = safe.y + safe.h - h;
  const open = ease.outExpo(clamp01(p));
  const tick = ease.outCubic(clamp01(p * 3));
  animated(scene, { alpha: 1 - ease.inCubic(clamp01(out)) }, () => {
    // The pill never leaves the safe box: it grows out of the tick instead of sliding in from the edge.
    withClip(ctx, { x, y, w: bar + (w - bar) * open, h }, [radius, radius * open, radius * open, radius], () => {
      ctx.fillStyle = rgba(palette.ink, 0.84);
      ctx.fillRect(x, y, w, h);
      drawText(ctx, layout, x + bar + padX - (1 - open) * padX, y + (h - textHeight) / 2, { color: "#ffffff", alpha: clamp01(open * 1.6 - 0.4) });
    });
    const tickH = h * tick;
    fillRoundRect(ctx, { x, y: y + (h - tickH) / 2, w: bar, h: tickH }, [radius, 0, 0, radius], palette.accent);
  });
}

export interface HookOptions {
  /** Show the spec's badge above the headline. */
  badge?: boolean;
  /** Show the sub-head below the headline, when the two together are short enough for a hook. */
  subhead?: boolean;
}

/**
 * The hook: badge, headline and sub-head stacked at the bottom of the text
 * column over a photo. `t` is seconds since the block started to appear, `out`
 * the 0→1 progress of its exit. The headline is complete within about a
 * second so the proposition is readable well inside the first three.
 */
export function hook(scene: Scene, t: number, out: number, opts: HookOptions = {}): void {
  if (t <= 0 || out >= 1) return;
  const { ctx, W, H, u, spec, fonts, palette } = scene;
  const column = copyColumn(scene);
  const showBadge = Boolean(opts.badge && spec.badge);
  const gapSub = u * 3.4;
  const fitted =
    opts.subhead && hookHasSubhead(spec)
      ? fitText(ctx, spec.subhead, { font: fonts.body, maxWidth: column.w, maxHeight: u * 19.5, maxLines: 4, maxSize: u * 4.5, minSize: u * 3.6 })
      : null;
  // A sub-head that would be cut off says less than none at all.
  const sub = fitted && !fitted.truncated ? fitted : null;
  const badgeSize = u * 3.1;
  const badgeH = badgeSize * 2.05;
  const gapBadge = u * 3.4;
  const fixed = (showBadge ? badgeH + gapBadge : 0) + (sub ? gapSub + sub.height : 0);
  const headline = fitText(ctx, spec.headline, {
    font: fonts.display,
    maxWidth: column.w,
    // Whatever the badge and sub-head leave below the corner brand mark, and never more than half the box.
    maxHeight: Math.min(column.h * 0.5, column.h - cornerBrandHeight(scene) - fixed),
    maxLines: 5,
    maxSize: u * 16,
    minSize: u * 4.6,
    balance: true,
  });
  // An all-caps headline that ends the stack keeps its comma tails inside the box too.
  const top = column.y + column.h - fixed - headline.height - (sub ? 0 : inkTail(headline) - headline.descent);
  const fade = 1 - ease.inCubic(clamp01(out));

  // Extra depth behind the hook so it reads on bright photos.
  animated(scene, { alpha: fade * progress(t, 0, 0.4) }, () => {
    const from = top - H * 0.16;
    scrim(ctx, { x: 0, y: from, w: W, h: H - from }, { from: "bottom", color: palette.ink, strength: 0.62, hold: 0.45 });
  });
  let y = top;
  if (showBadge) {
    const p = progress(t, 0.1, 0.45, ease.outBack);
    // It grows from its left end, so the overshoot of the pop never crosses the edge of the safe box.
    animated(scene, { alpha: clamp01(p * 1.5) * fade, scale: 0.8 + 0.2 * p, origin: { x: column.x, y: y + badgeH / 2 } }, () => {
      badge(scene, spec.badge, { x: column.x, y, size: badgeSize, style: "accent" });
    });
    y += badgeH + gapBadge;
  }
  revealText(ctx, headline, column.x, y, {
    color: "#ffffff",
    accentColor: palette.accentOnDark,
    shadow: { color: rgba("#000000", 0.5), blur: u * 2.4, offsetY: u * 0.3 },
    enter: (row) => progress(t, 0.2 + row * 0.11, 0.5, ease.outExpo),
    exit: out,
  });
  if (sub) {
    revealText(ctx, sub, column.x, y + headline.height + gapSub, {
      color: rgba("#ffffff", 0.94),
      shadow: { color: rgba("#000000", 0.5), blur: u * 2 },
      enter: (row) => progress(t, 0.7 + row * 0.07, 0.5, ease.outExpo),
      exit: out,
    });
  }
}

// ───────────────────────────── Closing card ─────────────────────────────

interface EndCardLayout {
  column: Rect;
  markH: number;
  markY: number;
  headline: TextLayout;
  headlineY: number;
  sub: TextLayout | null;
  subY: number;
  buttonH: number;
  buttonY: number;
  url: TextLayout;
  urlY: number;
  proof: "rating" | "trust" | null;
  proofY: number;
  trustItems: string[];
  legal: Block | null;
}

/**
 * Measures the closing card. The logo, button, address and licence line are
 * fixed; the headline takes the room that is left, and when that is not enough
 * for a headline of a decent size the sub-head and then the proof row give way.
 */
function layoutEndCard(scene: Scene): EndCardLayout {
  const { ctx, u, spec, fonts, brand } = scene;
  const column = copyColumn(scene);
  // The licence line is pinned to the bottom of the column; everything else shares the room above it.
  const legal = legalBlock(scene, { x: column.x, width: column.w, color: "#ffffff" });
  const room = column.h - (legal ? legal.gap + legal.height : 0);
  const markH = u * 8.6;
  const buttonH = u * 11.2;
  const gaps = { mark: u * 4.6, sub: u * 3.2, button: u * 4.6, url: u * 3.4, proof: u * 3.6 };
  const url = fitLine(ctx, brand.displayUrl, { font: fonts.bodyBold, size: u * 3.9, maxWidth: column.w });
  const hasRating = Boolean(brand.rating && brand.rating.value >= 4);
  const trustItems = hasRating ? [] : brand.badges.slice(0, 2);
  let proof: EndCardLayout["proof"] = hasRating ? "rating" : trustItems.length ? "trust" : null;
  const proofHeight = () => (proof === "rating" ? u * 3.6 : proof === "trust" ? u * 5.4 : 0);

  const measureSub = (lines: number) =>
    fitText(ctx, spec.subhead, { font: fonts.body, maxWidth: column.w, maxHeight: u * 18, maxLines: lines, maxSize: u * 4.1, minSize: u * 3.5, balance: true });
  let sub = spec.subhead ? measureSub(3) : null;
  // A sub-head that would be cut off says less than none at all.
  if (sub?.truncated) sub = null;

  const fixed = () =>
    markH + gaps.mark + (sub ? gaps.sub + sub.height : 0) + gaps.button + buttonH + gaps.url + url.capHeight + (proof ? gaps.proof + proofHeight() : 0);
  const minHeadline = u * 22;
  if (room - fixed() < minHeadline) sub = null;
  if (room - fixed() < minHeadline) proof = null;

  const headline = fitText(ctx, spec.headline, {
    font: fonts.display,
    maxWidth: column.w,
    maxHeight: Math.max(u * 12, room - fixed()),
    maxLines: 5,
    maxSize: u * 12.5,
    minSize: u * 4.4,
    balance: true,
  });

  const total = fixed() + headline.height;
  const markY = column.y + Math.max(0, (room - total) / 2);
  const headlineY = markY + markH + gaps.mark;
  const subY = headlineY + headline.height + gaps.sub;
  const buttonY = (sub ? subY + sub.height : headlineY + headline.height) + gaps.button;
  const urlY = buttonY + buttonH + gaps.url;
  const proofY = urlY + url.capHeight + gaps.proof;
  return { column, markH, markY, headline, headlineY, sub, subY, buttonH, buttonY, url, urlY, proof, proofY, trustItems, legal };
}

/**
 * Closing card shared by every video: logo, hook, button, address and proof,
 * left-aligned in the text column so nothing sits under a platform's buttons.
 * `t` is seconds since the card started; elements arrive in sequence within
 * `END_CARD_BUILD` and then hold. `backdropIndex` is the photo behind the
 * card, or null to stay on the brand colour.
 */
export function endCard(scene: Scene, t: number, backdropIndex: number | null): void {
  if (t <= 0) return;
  const { ctx, W, H, u, spec, palette, photos } = scene;

  // Backdrop: blurred last shot under a brand-tinted dark wash.
  const photo = photos.length && backdropIndex !== null ? photos[backdropIndex % photos.length] : null;
  animated(scene, { alpha: progress(t, 0, 0.45, ease.outCubic) }, () => {
    if (photo) cover(ctx, photo.blurred ?? photo.image, { x: 0, y: 0, w: W, h: H }, { focus: photo.focus, zoom: 1.12 + 0.03 * clamp01(t / 4) });
    else brandBackdrop(scene, t * 0.25);
    ctx.fillStyle = rgba(palette.ink, photo ? 0.72 : 0.6);
    ctx.fillRect(0, 0, W, H);
    scrim(ctx, { x: 0, y: H * 0.45, w: W, h: H * 0.55 }, { from: "bottom", color: palette.primary, strength: 0.55 });
  });

  const layout = layoutEndCard(scene);
  const { column } = layout;

  // Logo tile pops in.
  const pMark = progress(t, 0.08, 0.45, ease.outBack);
  animated(scene, { alpha: clamp01(pMark * 1.4), scale: lerp(0.8, 1, pMark), origin: { x: column.x + layout.markH / 2, y: layout.markY + layout.markH / 2 } }, () => {
    brandMark(scene, { x: column.x, y: layout.markY, height: layout.markH, color: "#ffffff", maxWidth: column.w });
  });

  revealText(ctx, layout.headline, column.x, layout.headlineY, {
    color: "#ffffff",
    accentColor: palette.accentOnDark,
    enter: (row) => progress(t, 0.22 + row * 0.09, 0.5, ease.outExpo),
  });
  if (layout.sub) {
    revealText(ctx, layout.sub, column.x, layout.subY, { color: rgba("#ffffff", 0.9), enter: (row) => progress(t, 0.5 + row * 0.06, 0.5, ease.outExpo) });
  }

  const pButton = progress(t, 0.6, 0.5, ease.outBack);
  // After arriving, the button breathes gently to draw the eye. It grows from its left end, where it is anchored.
  const pulse = t > 1.4 ? 1 + 0.02 * Math.sin((t - 1.4) * Math.PI * 1.6) : 1;
  animated(
    scene,
    { alpha: clamp01(pButton * 1.5), scale: lerp(0.85, 1, pButton) * pulse, origin: { x: column.x + layout.buttonH / 2, y: layout.buttonY + layout.buttonH / 2 } },
    () => {
      // Slightly narrower than the column so the pop and the pulse stay inside it.
      ctaButton(scene, spec.cta, { x: column.x, y: layout.buttonY, height: layout.buttonH, maxWidth: column.w * 0.95, style: "accent" });
    },
  );

  drawText(ctx, layout.url, column.x, layout.urlY, { color: rgba("#ffffff", 0.95), alpha: progress(t, 0.78, 0.42) });

  // The last element to arrive; it completes exactly at END_CARD_BUILD.
  animated(scene, { alpha: progress(t, END_CARD_BUILD - 0.42, 0.42) }, () => {
    if (layout.proof === "rating") ratingRow(scene, column.x, layout.proofY, u * 3.6, "#ffffff");
    else if (layout.proof === "trust")
      trustRow(scene, layout.trustItems, { x: column.x, y: layout.proofY, w: column.w }, { size: u * 2.9, color: "#ffffff", iconColor: palette.accentOnDark, maxRows: 1 });
    layout.legal?.draw(column.y + column.h - layout.legal.height);
  });
}
