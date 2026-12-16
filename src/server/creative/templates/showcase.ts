import "server-only";
import { clamp01, progress } from "../anim";
import { LEAD, beatsFor, captionChip, closeOut, cornerBrand, endCard, hook, hookSeconds, kenBurns, spreadBeats, transition, videoScrims, type TransitionKind } from "./video-common";
import type { Scene, VideoTemplate } from "../types";

/** Seconds each job photo stays up: long enough to take the picture in and read its caption. */
const SHOT_SECONDS = 2.1;
const TRANSITIONS: TransitionKind[] = ["push", "wipe", "zoom"];
const TRANSITION_SECONDS = 0.5;
const HOOK_HEAD_START = 0.15;

type TimingScene = Pick<Scene, "photos" | "spec">;

/** At least three shots even with one or two photos (the same photo is re-framed). */
function shotCount(scene: TimingScene): number {
  return Math.min(5, Math.max(3, scene.photos.length));
}

interface Timeline {
  /** Start time of each shot, plus the end-card start as the last entry. */
  starts: number[];
  total: number;
}

function timeline(scene: TimingScene, beat: number): Timeline {
  const intro = beatsFor(hookSeconds(scene.spec, { subhead: true, min: 3.2, max: 4.8 }), beat, { step: 2 });
  const shot = beatsFor(SHOT_SECONDS, beat, { min: 2 });
  const later = shotCount(scene) - 1;
  const closing = closeOut(intro + later * shot, beat);
  // Beats the closing adds go to the photos, not the hook: more time on the work behind the same quick opening.
  const added = spreadBeats(closing.bodyBeats - (intro + later * shot), later);
  const starts = [0, intro * beat];
  for (const extra of added) starts.push(starts[starts.length - 1] + (shot + extra) * beat);
  return { starts, total: closing.totalBeats * beat };
}

/**
 * Project showcase reel: a hook over the first photo, a run of job photos with
 * captions cut on the beat, then the closing call-to-action card.
 */
export const showcaseTemplate: VideoTemplate = {
  id: "showcase",
  photoCount: 5,
  needsBlur: true,
  duration(scene, beat) {
    return timeline(scene, beat).total;
  },
  draw(scene, t, _total, beat) {
    const { spec, photos } = scene;
    const { starts } = timeline(scene, beat);
    const n = starts.length - 1;
    const endStart = starts[n] - LEAD;

    // Which shot is on screen.
    let k = 0;
    while (k < n - 1 && t >= starts[k + 1] - LEAD) k++;
    const shotLocal = (i: number) => (t - starts[i]) / (starts[i + 1] - starts[i]);
    const photoIndex = (i: number) => (photos.length ? i % photos.length : 0);
    // A photo that comes round again is framed differently, so a one-photo reel still moves.
    const drawShot = (i: number) => kenBurns(scene, photoIndex(i), shotLocal(i), i + (photos.length < 3 ? Math.floor(i / Math.max(1, photos.length)) : 0));

    if (t < endStart + 0.5) {
      if (k > 0) {
        const p = clamp01((t - (starts[k] - LEAD)) / TRANSITION_SECONDS);
        if (p < 1) drawShot(k - 1);
        transition(scene, TRANSITIONS[(k - 1 + spec.seed) % TRANSITIONS.length], p, () => drawShot(k));
      } else {
        drawShot(0);
      }
      videoScrims(scene);
      cornerBrand(scene, progress(t, 0, 0.35) * (1 - progress(t, endStart, 0.2)));

      // The hook is already arriving on the very first frame, which platforms may use as the cover.
      const hookEnd = starts[1] - LEAD;
      hook(scene, t + HOOK_HEAD_START, (t - (hookEnd - 0.4)) / 0.35, { badge: true, subhead: true });

      // Caption for each later shot.
      if (k >= 1) {
        const local = t - starts[k];
        const length = starts[k + 1] - starts[k];
        captionChip(scene, spec.photoCaptions[photoIndex(k)] ?? "", (local - 0.12) / 0.5, (local - (length - 0.42)) / 0.28);
      }
    }

    // The closing card fades in over the last shot.
    endCard(scene, t - endStart, photoIndex(n - 1));
  },
};
