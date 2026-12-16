import "server-only";
import { seeded } from "./anim";
import type { CreativeSpec } from "@/lib/types";

/**
 * Procedural backing tracks. Everything is synthesised from oscillators and
 * noise, so the music is original, licence-free and always exactly as long as
 * the video. Cuts in the video templates land on this beat grid.
 */

export type MusicMood = CreativeSpec["music"];

const SR = 44_100;

interface MoodDef {
  bpm: number;
  /** One chord per bar, as MIDI note numbers (root first). */
  chords: number[][];
  /** Chord used for the final resolving bar. */
  home: number[];
  /** Beats (0-3) that get a kick drum. */
  kick: number[];
  /** Eighth-note steps (0-7) that get a hi-hat. */
  hats: number[];
  /** Eighth-note steps (0-7) that get a bass note. */
  bass: number[];
  /** Order in which chord tones are plucked, one per eighth note. */
  arp: number[];
  clap: number;
  padLevel: number;
}

const MOODS: Record<Exclude<MusicMood, "none">, MoodDef> = {
  // D major, I-V-vi-IV: bright and optimistic.
  upbeat: {
    bpm: 112,
    chords: [
      [50, 54, 57, 62],
      [45, 49, 52, 57],
      [47, 50, 54, 59],
      [43, 47, 50, 55],
    ],
    home: [50, 54, 57, 62],
    kick: [0, 1, 2, 3],
    hats: [1, 3, 5, 7],
    bass: [0, 3, 4, 7],
    arp: [0, 2, 1, 2, 3, 2, 1, 2],
    clap: 0.17,
    padLevel: 0.05,
  },
  // C major with sevenths: relaxed and trustworthy.
  warm: {
    bpm: 92,
    chords: [
      [48, 52, 55, 59],
      [45, 48, 52, 55],
      [41, 45, 48, 52],
      [43, 47, 50, 52],
    ],
    home: [48, 52, 55, 59],
    kick: [0, 2],
    hats: [2, 6],
    bass: [0, 4],
    arp: [0, 1, 2, 3, 2, 1, 2, 3],
    clap: 0.08,
    padLevel: 0.062,
  },
  // E minor, i-VI-III-VII: energetic.
  driving: {
    bpm: 124,
    chords: [
      [52, 55, 59, 64],
      [48, 52, 55, 60],
      [43, 47, 50, 55],
      [50, 54, 57, 62],
    ],
    home: [52, 55, 59, 64],
    kick: [0, 1, 2, 3],
    hats: [0, 1, 2, 3, 4, 5, 6, 7],
    bass: [0, 1, 2, 3, 4, 5, 6, 7],
    arp: [0, 2, 3, 2, 1, 2, 3, 2],
    clap: 0.19,
    padLevel: 0.046,
  },
};

/** Tempo of a mood. Silent videos keep the upbeat grid so their pacing is the same. */
export function musicBpm(mood: MusicMood): number {
  return mood === "none" ? MOODS.upbeat.bpm : MOODS[mood].bpm;
}

/** Length of one beat in seconds. */
export function beatSeconds(mood: MusicMood): number {
  return 60 / musicBpm(mood);
}

const freq = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

export interface Track {
  wav: Buffer;
  seconds: number;
  bpm: number;
}

/** Renders `seconds` of music (or silence) as a 16-bit stereo WAV. */
export function renderTrack(mood: MusicMood, seconds: number, seed = 1): Track {
  const n = Math.ceil(seconds * SR);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const bpm = musicBpm(mood);
  if (mood !== "none") synthesize(MOODS[mood], left, right, seed);
  return { wav: encodeWav(left, right), seconds: n / SR, bpm };
}

function synthesize(m: MoodDef, L: Float32Array, R: Float32Array, seed: number): void {
  const n = L.length;
  const rand = seeded(seed * 7919 + 13);
  const beat = 60 / m.bpm;
  const bar = beat * 4;
  const eighth = beat / 2;
  const total = n / SR;
  const bars = Math.max(2, Math.ceil(total / bar - 1e-6));
  // The last bar resolves to the home chord and the bar before it is the dominant-ish final chord of the loop.
  const chordAt = (b: number) => (b >= bars - 1 ? m.home : m.chords[b % m.chords.length]);
  const introBars = 1; // drums enter after the first bar
  const outroStart = (bars - 1) * bar;

  // Shared sidechain envelope: everything tonal ducks a little on each kick, the classic "pumping" feel.
  const duck = new Float32Array(n).fill(1);

  const add = (buf: Float32Array, i: number, v: number) => {
    if (i >= 0 && i < n) buf[i] += v;
  };

  // ── Kick ──
  for (let b = introBars; b < bars; b++) {
    const hits = b === bars - 1 ? [0] : m.kick;
    for (const k of hits) {
      const start = Math.round((b * bar + k * beat) * SR);
      let phase = 0;
      const len = Math.round(0.42 * SR);
      for (let i = 0; i < len; i++) {
        const t = i / SR;
        const f = 44 + 118 * Math.exp(-t / 0.032);
        phase += (2 * Math.PI * f) / SR;
        const env = Math.exp(-t / 0.17) * Math.min(1, i / 40);
        const click = i < 90 ? (1 - i / 90) * 0.25 * (rand() * 2 - 1) : 0;
        const v = (Math.sin(phase) * env + click) * 0.6;
        add(L, start + i, v);
        add(R, start + i, v);
        const d = start + i;
        if (d < n) duck[d] = Math.min(duck[d], 1 - 0.5 * Math.exp(-t / 0.11));
      }
    }
  }

  // ── Clap on beats 2 and 4 (band-passed noise burst) ──
  for (let b = introBars; b < bars - 1; b++) {
    for (const k of [1, 3]) {
      const start = Math.round((b * bar + k * beat) * SR);
      let lp = 0;
      let lp2 = 0;
      let hp = 0;
      const len = Math.round(0.2 * SR);
      for (let i = 0; i < len; i++) {
        const t = i / SR;
        const x = rand() * 2 - 1;
        // Two cascaded low-pass stages keep the clap soft rather than hissy.
        lp += 0.34 * (x - lp);
        lp2 += 0.34 * (lp - lp2);
        hp += 0.08 * (lp2 - hp);
        const band = lp2 - hp;
        // Three quick bursts then a tail, like layered hand claps.
        const burst = t < 0.03 ? 0.6 + 0.4 * Math.abs(Math.sin(t * 330)) : 1;
        const env = Math.exp(-t / 0.07) * burst;
        const v = band * env * m.clap * 2.4;
        add(L, start + i, v * 0.95);
        add(R, start + i, v * 1.05);
      }
    }
  }

  // ── Hi-hats ──
  const hatStartBar = 0;
  for (let b = hatStartBar; b < bars - 1; b++) {
    for (const step of m.hats) {
      const start = Math.round((b * bar + step * eighth) * SR);
      let lp = 0;
      const len = Math.round(0.06 * SR);
      const level = (b < introBars ? 0.5 : 1) * (step % 2 === 1 ? 0.075 : 0.05);
      const pan = 0.5 + (rand() - 0.5) * 0.3;
      for (let i = 0; i < len; i++) {
        const t = i / SR;
        const x = rand() * 2 - 1;
        lp += 0.5 * (x - lp);
        const v = (x - lp) * Math.exp(-t / 0.018) * level;
        add(L, start + i, v * (1 - pan) * 2);
        add(R, start + i, v * pan * 2);
      }
    }
  }

  // ── Bass ──
  for (let b = introBars; b < bars; b++) {
    const root = chordAt(b)[0] - 12;
    const steps = b === bars - 1 ? [0] : m.bass;
    for (const step of steps) {
      const start = Math.round((b * bar + step * eighth) * SR);
      const hold = b === bars - 1 ? bar * 0.9 : eighth * 0.92;
      const len = Math.round(hold * SR);
      const f = freq(root);
      for (let i = 0; i < len; i++) {
        const t = i / SR;
        const env = Math.min(1, i / 120) * Math.exp(-t / (hold * 0.9)) * Math.min(1, (len - i) / 400);
        const ph = 2 * Math.PI * f * t;
        const v = (Math.sin(ph) + 0.32 * Math.sin(2 * ph) + 0.1 * Math.sin(3 * ph)) * env * 0.26;
        const idx = start + i;
        if (idx < n) {
          const d = duck[idx];
          L[idx] += v * d;
          R[idx] += v * d;
        }
      }
    }
  }

  // ── Pad: additive chord tones with slow attack, two slightly detuned voices per note ──
  for (let b = 0; b < bars; b++) {
    const chord = chordAt(b);
    const start = Math.round(b * bar * SR);
    const length = b === bars - 1 ? total - b * bar + 0.1 : bar + 0.35; // overlap into the next bar
    const len = Math.round(length * SR);
    chord.forEach((note, voice) => {
      const f = freq(note + 12);
      const pan = 0.5 + (voice - (chord.length - 1) / 2) * 0.16;
      for (const detune of [-0.0035, 0.0035]) {
        const w = 2 * Math.PI * f * (1 + detune);
        const phase0 = rand() * Math.PI * 2;
        for (let i = 0; i < len; i++) {
          const t = i / SR;
          const env = Math.min(1, t / 0.28) * Math.min(1, (length - t) / 0.35);
          const ph = w * t + phase0;
          const v = (Math.sin(ph) + 0.42 * Math.sin(2 * ph) + 0.16 * Math.sin(3 * ph) + 0.06 * Math.sin(4 * ph)) * env * m.padLevel;
          const idx = start + i;
          if (idx < n && env > 0) {
            const d = 0.55 + 0.45 * duck[idx];
            L[idx] += v * (1 - pan) * 2 * d;
            R[idx] += v * pan * 2 * d;
          }
        }
      }
    });
  }

  // ── Plucked arpeggio into a ping-pong delay ──
  const dryL = new Float32Array(n);
  const dryR = new Float32Array(n);
  for (let b = 0; b < bars; b++) {
    const chord = chordAt(b);
    const steps = b === bars - 1 ? [0] : [0, 1, 2, 3, 4, 5, 6, 7];
    for (const step of steps) {
      // Leave gaps in the first bar so the track builds.
      if (b === 0 && step % 2 === 1) continue;
      const note = chord[m.arp[step] % chord.length] + 24;
      const start = Math.round((b * bar + step * eighth) * SR);
      const f = freq(note);
      const len = Math.round(0.55 * SR);
      const level = 0.1 * (step % 4 === 0 ? 1.15 : 0.85);
      const pan = step % 2 === 0 ? 0.38 : 0.62;
      for (let i = 0; i < len; i++) {
        const t = i / SR;
        const env = Math.min(1, i / 60) * Math.exp(-t / 0.16);
        const ph = 2 * Math.PI * f * t;
        // Bright at the attack, mellowing as it decays (upper partials fade faster).
        const v = (Math.sin(ph) + 0.5 * Math.exp(-t / 0.05) * Math.sin(2 * ph) + 0.25 * Math.exp(-t / 0.03) * Math.sin(3 * ph)) * env * level;
        add(dryL, start + i, v * (1 - pan) * 2);
        add(dryR, start + i, v * pan * 2);
      }
    }
  }
  const delay = Math.round(beat * 0.75 * SR);
  for (let i = 0; i < n; i++) {
    const fbL = i >= delay ? dryR[i - delay] * 0.36 : 0;
    const fbR = i >= delay ? dryL[i - delay] * 0.36 : 0;
    dryL[i] += fbL;
    dryR[i] += fbR;
    const d = 0.7 + 0.3 * duck[i];
    L[i] += dryL[i] * d;
    R[i] += dryR[i] * d;
  }

  // ── Master: soft clip, normalise, fades ──
  let peak = 0;
  const drive = 1.25;
  const norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    L[i] = Math.tanh(L[i] * drive) / norm;
    R[i] = Math.tanh(R[i] * drive) / norm;
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  }
  // Peak of about -4 dBFS leaves headroom for AAC encoding and lands near the -14 LUFS that platforms normalise to.
  const gain = peak > 0 ? 0.62 / peak : 1;
  const fadeIn = Math.round(0.03 * SR);
  const fadeOut = Math.round(Math.min(1.4, Math.max(0.6, total - outroStart)) * SR);
  for (let i = 0; i < n; i++) {
    let g = gain;
    if (i < fadeIn) g *= i / fadeIn;
    if (i > n - fadeOut) {
      const f = (n - i) / fadeOut;
      g *= f * f;
    }
    L[i] *= g;
    R[i] *= g;
  }
}

function encodeWav(left: Float32Array, right: Float32Array): Buffer {
  const n = left.length;
  const data = Buffer.alloc(44 + n * 4);
  data.write("RIFF", 0);
  data.writeUInt32LE(36 + n * 4, 4);
  data.write("WAVE", 8);
  data.write("fmt ", 12);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20); // PCM
  data.writeUInt16LE(2, 22); // stereo
  data.writeUInt32LE(SR, 24);
  data.writeUInt32LE(SR * 4, 28);
  data.writeUInt16LE(4, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(n * 4, 40);
  let o = 44;
  for (let i = 0; i < n; i++) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, left[i])) * 32767), o);
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, right[i])) * 32767), o + 2);
    o += 4;
  }
  return data;
}
