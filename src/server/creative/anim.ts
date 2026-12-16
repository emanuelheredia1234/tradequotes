/** Easing and timing helpers for the video templates. All times are in seconds. */

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export const ease = {
  linear: (t: number) => t,
  outCubic: (t: number) => 1 - (1 - t) ** 3,
  outQuart: (t: number) => 1 - (1 - t) ** 4,
  outExpo: (t: number) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t)),
  inCubic: (t: number) => t ** 3,
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
  inOutSine: (t: number) => -(Math.cos(Math.PI * t) - 1) / 2,
  /** Slight overshoot, for elements that pop in. */
  outBack: (t: number) => {
    const c = 1.55;
    return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
  },
};

export type Easing = (t: number) => number;

/** 0 before `start`, 1 after `start + duration`, eased in between. */
export function progress(t: number, start: number, duration: number, easing: Easing = ease.outCubic): number {
  if (duration <= 0) return t >= start ? 1 : 0;
  return easing(clamp01((t - start) / duration));
}

/** Value that moves from `from` to `to` over the given window. */
export function tween(t: number, start: number, duration: number, from: number, to: number, easing: Easing = ease.outCubic): number {
  return lerp(from, to, progress(t, start, duration, easing));
}

/** 1 while visible, fading in after `start` and out before `end`. */
export function fadeInOut(t: number, start: number, end: number, fadeIn = 0.3, fadeOut = 0.25): number {
  if (t <= start || t >= end) return 0;
  return Math.min(progress(t, start, fadeIn, ease.outCubic), 1 - progress(t, end - fadeOut, fadeOut, ease.inCubic));
}

/** Deterministic pseudo-random generator so a spec always renders the same way. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
