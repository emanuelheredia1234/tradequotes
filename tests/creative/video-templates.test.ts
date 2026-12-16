import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import type { CreativeSpec, FontPairId, VideoTemplateId } from "@/lib/types";
import { resetEnvCache } from "@/server/env";
import { beatSeconds } from "@/server/creative/audio";
import { cleanText, type Ctx, type Rect } from "@/server/creative/draw";
import { ffmpegPath } from "@/server/creative/ffmpeg";
import { renderVideo } from "@/server/creative/render-video";
import { createScene, loadAssets, storyLowerRight } from "@/server/creative/scene";
import { READ_WPS, wordCount } from "@/server/creative/templates/video-common";
import { VIDEO_TEMPLATE_IDS, videoTemplate } from "@/server/creative/templates";
import type { RenderBrand, RenderInput, RenderPhotoInput } from "@/server/creative/types";

const TEMPLATES: VideoTemplateId[] = ["showcase", "before_after_reveal", "offer_promo", "review_spotlight", "tips"];

// ───────────────────────────── Fixtures ─────────────────────────────

const HEADLINE_70 = "Stop putting off the *roof repair* your home has needed for far too long";
const SUBHEAD_110 = "Send us a few photos today and get an honest price range by email in minutes, with no pushy sales calls. Ever.";
const CTA_24 = "Get a Free Roofing Quote";
const REVIEW_420 =
  "We interviewed four contractors before choosing this team and it was the best decision we made all year. They showed up on time every single day, protected our floors, kept us updated with photos, and finished the whole kitchen two days ahead of schedule. The tile work is flawless and the cabinets line up perfectly. Our neighbours have already asked for their number. We would hire them again without a second thought.";
const LONG_BULLETS = [
  "Shingles curling, cracked or missing after the last big storm",
  "Brown water stains spreading on the ceiling after heavy rain",
  "Gutters pulling away from the fascia boards at the corners",
  "Your roof is more than twenty years old and never inspected",
];

const BRAND: Omit<RenderBrand, "logo"> = {
  name: "Brightline Remodeling",
  phone: "(512) 555-0142",
  displayUrl: "tradequotes.app/q/brightline",
  quoteUrl: "https://tradequotes.app/q/brightline",
  city: "Austin",
  colors: { primary: "#12355b", accent: "#ff6b2c", ink: "#0b1220", paper: "#f7f4ee" },
  fontPair: "bold",
  tagline: "Kitchens and baths done right",
  badges: ["Licensed & Insured", "Free Estimates", "5-Year Warranty"],
  rating: { value: 4.9, count: 127 },
  licenseLine: "CA Lic. #1045678",
};

const SPEC: CreativeSpec = {
  template: "showcase",
  angle: "offer",
  photoIds: [],
  headline: "Your dream kitchen starts with a *free quote*",
  subhead: "Tell us about your project and get a price range in about a minute.",
  cta: "Get My Free Quote",
  badge: "Free estimates",
  bullets: ["Cabinets that stick or sag", "Counters stained or chipped", "Not enough storage or light"],
  review: { author: "Dana M.", text: "They finished our kitchen a week early and the crew left the house spotless every single day.", rating: 5, source: "google" },
  photoCaptions: ["Kitchen remodel", "Walk-in shower", "Custom vanity", "Exterior repaint"],
  music: "upbeat",
  seed: 42,
};

interface Case {
  name: string;
  spec: Partial<CreativeSpec>;
  brand: Partial<Omit<RenderBrand, "logo">>;
  photos: number;
  logo: "none" | "square" | "wordmark";
}

const CASES: Case[] = [
  { name: "typical copy, five photos", spec: {}, brand: {}, photos: 5, logo: "none" },
  {
    name: "longest copy, wordmark logo",
    spec: {
      headline: HEADLINE_70,
      subhead: SUBHEAD_110,
      cta: CTA_24,
      badge: "Spring booking now open",
      bullets: LONG_BULLETS,
      review: { author: "Christopher Montgomery-Hall", text: REVIEW_420, rating: 4.5, source: "facebook" },
    },
    brand: {
      name: "Hernandez & Sons Roofing and Exteriors",
      licenseLine: "ROC #324571 · Licensed, bonded & insured in AZ and NM",
      displayUrl: "tradequotes.app/q/hernandez-and-sons-roofing",
      fontPair: "friendly",
    },
    photos: 5,
    logo: "wordmark",
  },
  {
    name: "one photo, warm music, longest copy in an all-caps face",
    spec: { headline: HEADLINE_70, bullets: LONG_BULLETS, review: { author: "Dana M.", text: REVIEW_420, rating: 4, source: "yelp" }, music: "warm" },
    brand: { fontPair: "impact" },
    photos: 1,
    logo: "none",
  },
  {
    name: "no photos, very light brand colour, square logo, driving music",
    spec: { music: "driving" },
    brand: { colors: { primary: "#fde68a", accent: "#fbbf24", ink: "#1c1917", paper: "#fffdf5" }, rating: null, fontPair: "classic" },
    photos: 0,
    logo: "square",
  },
  {
    name: "shortest copy, two photos, no proof, silent",
    spec: { headline: "Cold house?", subhead: "", badge: "", bullets: ["Fast", "Tidy"], review: { author: "Al", text: "Fast, tidy and fair.", rating: 5, source: "manual" }, music: "none" },
    brand: { colors: { primary: "#0a0a0a", accent: "#1f2937", ink: "#030712", paper: "#f3f4f6" }, rating: null, badges: [], licenseLine: null, fontPair: "editorial" },
    photos: 2,
    logo: "none",
  },
];

let photos: RenderPhotoInput[] = [];
let logos: Record<Case["logo"], Buffer | null> = { none: null, square: null, wordmark: null };

/** Small two-tone pictures, landscape like most job photos: enough to decode, crop, blur and pan, and quick to make. */
async function tinyPhoto(index: number): Promise<RenderPhotoInput> {
  const hue = (index * 67) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">
    <rect width="100%" height="100%" fill="hsl(${hue} 45% 60%)"/><rect y="48" width="100%" height="32" fill="hsl(${hue} 30% 30%)"/></svg>`;
  return { id: `photo_${index}`, data: await sharp(Buffer.from(svg)).jpeg().toBuffer() };
}

beforeAll(async () => {
  photos = await Promise.all(Array.from({ length: 5 }, (_, i) => tinyPhoto(i)));
  const png = (w: number, h: number, fill: string) => sharp({ create: { width: w, height: h, channels: 4, background: fill } }).png().toBuffer();
  logos = { none: null, square: await png(60, 60, "#c2410c"), wordmark: await png(200, 50, "#14532d") };
});

function inputFor(template: VideoTemplateId, testCase: Case, fontPair?: FontPairId): RenderInput {
  const brand: RenderBrand = { ...BRAND, ...testCase.brand, logo: logos[testCase.logo] };
  if (fontPair) brand.fontPair = fontPair;
  return { spec: { ...SPEC, ...testCase.spec, template }, brand, photos: photos.slice(0, testCase.photos) };
}

// ───────────────────────────── Instrumented playback ─────────────────────────────

/** A word as the viewer sees it: where it is (after transform and clipping) and how opaque. */
interface Drawn {
  text: string;
  box: Rect;
  alpha: number;
}

interface Frame {
  t: number;
  texts: Drawn[];
  logos: Rect[];
}

interface Playback {
  total: number;
  safe: Rect;
  W: number;
  H: number;
  frames: Frame[];
}

const right = (r: Rect) => r.x + r.w;
const bottom = (r: Rect) => r.y + r.h;

function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(right(a), right(b)) - x;
  const h = Math.min(bottom(a), bottom(b)) - y;
  return w > 0.5 && h > 0.5 ? { x, y, w, h } : null;
}

function deviceBox(ctx: Ctx, r: Rect): Rect {
  const m = ctx.getTransform();
  const corners = [
    [r.x, r.y],
    [r.x + r.w, r.y],
    [r.x, r.y + r.h],
    [r.x + r.w, r.y + r.h],
  ].map(([x, y]) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f }));
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Frames sampled per second of video: enough to see every hold and transition, few enough to keep the suite quick. */
const SAMPLE_FPS = 6;

/**
 * Plays a template the way `renderVideo` does, at half size and without
 * encoding, and records where every word and logo lands in each sampled frame.
 * Clipping is tracked so a row still hidden behind its reveal mask does not
 * count as visible.
 */
async function play(input: RenderInput): Promise<Playback> {
  const template = videoTemplate(input.spec.template);
  if (!template) throw new Error(`no video template ${input.spec.template}`);
  const assets = await loadAssets(input, { width: 540, height: 960 }, { photoCount: template.photoCount, blur: template.needsBlur, qr: template.needsQr });
  const { scene } = createScene(input, "story", assets, 0.5);
  const { ctx } = scene;
  const beat = beatSeconds(input.spec.music);
  const total = template.duration(scene, beat);

  let clip: Rect | null = null;
  const clips: (Rect | null)[] = [];
  let path: Rect | null = null;
  let frame: Frame = { t: 0, texts: [], logos: [] };

  const original = {
    save: ctx.save.bind(ctx),
    restore: ctx.restore.bind(ctx),
    beginPath: ctx.beginPath.bind(ctx),
    rect: ctx.rect.bind(ctx),
    roundRect: ctx.roundRect.bind(ctx) as (...args: unknown[]) => void,
    clip: ctx.clip.bind(ctx) as (...args: unknown[]) => void,
    fillText: ctx.fillText.bind(ctx),
    drawImage: ctx.drawImage.bind(ctx) as (...args: unknown[]) => void,
  };
  ctx.save = () => {
    clips.push(clip);
    original.save();
  };
  ctx.restore = () => {
    clip = clips.pop() ?? null;
    original.restore();
  };
  ctx.beginPath = () => {
    path = null;
    original.beginPath();
  };
  ctx.rect = (x: number, y: number, w: number, h: number) => {
    path = deviceBox(ctx, { x, y, w, h });
    original.rect(x, y, w, h);
  };
  ctx.roundRect = ((x: number, y: number, w: number, h: number, radii?: unknown) => {
    path = deviceBox(ctx, { x, y, w, h });
    original.roundRect(x, y, w, h, radii);
  }) as typeof ctx.roundRect;
  ctx.clip = ((...args: unknown[]) => {
    if (path) clip = clip ? (intersect(clip, path) ?? { x: 0, y: 0, w: 0, h: 0 }) : path;
    original.clip(...args);
  }) as typeof ctx.clip;
  ctx.fillText = (text: string, x: number, y: number, maxWidth?: number) => {
    const m = ctx.measureText(text);
    const box = deviceBox(ctx, { x, y: y - m.actualBoundingBoxAscent, w: m.width, h: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent });
    const seen = clip ? intersect(box, clip) : box;
    if (seen && ctx.globalAlpha > 0.02) frame.texts.push({ text, box: seen, alpha: ctx.globalAlpha });
    original.fillText(text, x, y, maxWidth);
  };
  ctx.drawImage = ((...args: unknown[]) => {
    const [image, x, y, w, h] = args;
    if (image === scene.logo && typeof x === "number" && typeof y === "number" && typeof w === "number" && typeof h === "number" && ctx.globalAlpha > 0.02) {
      const box = deviceBox(ctx, { x, y, w, h });
      const seen = clip ? intersect(box, clip) : box;
      if (seen) frame.logos.push(seen);
    }
    original.drawImage(...args);
  }) as typeof ctx.drawImage;

  const frames: Frame[] = [];
  const count = Math.floor(total * SAMPLE_FPS);
  for (let i = 0; i < count; i++) {
    const t = i / SAMPLE_FPS;
    frame = { t, texts: [], logos: [] };
    clip = null;
    clips.length = 0;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    template.draw(scene, t, total, beat);
    frames.push(frame);
  }
  return { total, safe: scene.safe, W: scene.W, H: scene.H, frames };
}

const TOLERANCE = 1;
const inside = (inner: Rect, outer: Rect) =>
  inner.x >= outer.x - TOLERANCE && inner.y >= outer.y - TOLERANCE && right(inner) <= right(outer) + TOLERANCE && bottom(inner) <= bottom(outer) + TOLERANCE;
const overlap = (a: Rect, b: Rect) => Math.min(right(a), right(b)) - Math.max(a.x, b.x) > 2 && Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y) > 2;

/** Words as the renderer draws them: emphasis stars removed, case ignored (display fonts may be all caps). */
const words = (text: string) =>
  cleanText(text.replace(/\*/g, ""))
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

/** Words drawn at full strength in a frame: what a viewer can read at that moment. */
const readable = (frame: Frame) => new Set(frame.texts.filter((d) => d.alpha >= 0.9).flatMap((d) => words(d.text)));

/**
 * Wording the templates may add on their own: photo labels, the source of a
 * review, the rating row and tip numbers. Anything else has to come from the
 * contractor's spec or brand, so a template that starts inventing copy fails.
 */
const TEMPLATE_WORDS = ["before", "after", "the", "result", "google", "facebook", "yelp", "customer", "review", "reviews", "·", "1", "2", "3", "4"];

function allowedWords(input: RenderInput): Set<string> {
  const { spec, brand } = input;
  const sources = [spec.headline, spec.subhead, spec.cta, spec.badge, ...spec.bullets, ...spec.photoCaptions, brand.name, brand.displayUrl, brand.licenseLine ?? "", ...brand.badges];
  if (spec.review) sources.push(spec.review.text, spec.review.author);
  const allowed = new Set([...sources.flatMap(words), ...TEMPLATE_WORDS]);
  if (brand.rating) {
    allowed.add(brand.rating.value.toFixed(1));
    allowed.add(String(brand.rating.count));
  }
  const initials = brand.name
    .split(/\s+/)
    .filter((w) => /[a-z0-9]/i.test(w[0] ?? ""))
    .slice(0, 2)
    .map((w) => w[0].toLowerCase())
    .join("");
  allowed.add(initials);
  return allowed;
}

function expectSoundFrames(run: Playback, input: RenderInput, label: string): void {
  const story = storyLowerRight(run.W, run.H);
  const allowed = allowedWords(input);
  for (const frame of run.frames) {
    const at = `${label} at ${frame.t.toFixed(2)} s`;
    // Text that is still fading in or out is checked too, once it is visible at all.
    const visible = frame.texts.filter((d) => d.alpha >= 0.3);
    for (const d of visible) {
      expect(inside(d.box, run.safe), `${at}: "${d.text}" leaves the safe area`).toBe(true);
      if (bottom(d.box) > story.belowY) expect(right(d.box), `${at}: "${d.text}" runs under the button column`).toBeLessThanOrEqual(story.maxX + TOLERANCE);
      for (const word of words(d.text)) expect(allowed.has(word), `${at}: drew "${d.text}", which is neither in the spec nor in the brand`).toBe(true);
    }
    for (const logo of frame.logos) expect(inside(logo, run.safe), `${at}: the logo leaves the safe area`).toBe(true);
    const solid = frame.texts.filter((d) => d.alpha >= 0.6);
    for (let i = 0; i < solid.length; i++) {
      for (let j = i + 1; j < solid.length; j++) {
        expect(overlap(solid[i].box, solid[j].box), `${at}: "${solid[i].text}" overlaps "${solid[j].text}"`).toBe(false);
      }
    }
  }
}

/** The closing card must hold, complete, for the last 2.5 seconds: brand, headline, button and address. */
function expectClosingCard(run: Playback, input: RenderInput, label: string): void {
  const required = [...words(input.spec.headline), ...words(input.spec.cta), ...words(input.brand.displayUrl)];
  const closing = run.frames.filter((f) => f.t >= run.total - 2.5);
  expect(closing.length, label).toBeGreaterThanOrEqual(Math.floor(2.5 * SAMPLE_FPS) - 1);
  for (const frame of closing) {
    const seen = readable(frame);
    for (const word of required) expect(seen.has(word), `${label} at ${frame.t.toFixed(2)} s: "${word}" is not on the closing card`).toBe(true);
    const brandShown = input.brand.logo ? frame.logos.length > 0 : words(input.brand.name).every((w) => seen.has(w));
    expect(brandShown, `${label} at ${frame.t.toFixed(2)} s: the brand is not on the closing card`).toBe(true);
  }
}

/** Something to read is fully on screen within the first second. */
function expectEarlyHook(run: Playback, label: string): void {
  const early = run.frames.filter((f) => f.t <= 1).some((f) => [...readable(f)].length >= 2);
  expect(early, `${label}: nothing readable in the first second`).toBe(true);
}

/** Seconds during which every word of `text` is readable at once. */
function secondsReadable(run: Playback, text: string): number {
  const needed = words(text);
  return run.frames.filter((f) => {
    const seen = readable(f);
    return needed.every((w) => seen.has(w));
  }).length / SAMPLE_FPS;
}

// ───────────────────────────── Tests ─────────────────────────────

describe("video ad templates", () => {
  it("registers every video template under its own id", () => {
    expect([...VIDEO_TEMPLATE_IDS].sort()).toEqual([...TEMPLATES].sort());
    for (const id of TEMPLATES) expect(videoTemplate(id)?.id).toBe(id);
    expect(videoTemplate("hero")).toBeNull();
  });

  it("uses fixtures at the documented copy limits", () => {
    expect(HEADLINE_70.replace(/\*/g, "")).toHaveLength(70);
    expect(SUBHEAD_110).toHaveLength(110);
    expect(CTA_24).toHaveLength(24);
    expect(REVIEW_420).toHaveLength(420);
  });

  describe.each(TEMPLATES)("%s", (template) => {
    it.each(CASES)("plays 8-24 s, keeps every frame inside the safe area and ends on a full closing card: $name", async (testCase) => {
      const input = inputFor(template, testCase);
      const run = await play(input);
      const label = `${template} (${testCase.name})`;
      expect(run.total, label).toBeGreaterThanOrEqual(8);
      expect(run.total, label).toBeLessThanOrEqual(24);
      expectSoundFrames(run, input, label);
      expectEarlyHook(run, label);
      expectClosingCard(run, input, label);
    });
  });

  it("is deterministic: the same spec always lasts the same and draws the same words", async () => {
    const input = inputFor("showcase", CASES[0]);
    const [a, b] = [await play(input), await play(input)];
    expect(a.total).toBe(b.total);
    expect(a.frames.map((f) => f.texts.map((d) => d.text).join(" "))).toEqual(b.frames.map((f) => f.texts.map((d) => d.text).join(" ")));
  });

  it("quotes the whole review with its author, and holds each page long enough to read", async () => {
    for (const testCase of CASES) {
      const input = inputFor("review_spotlight", testCase);
      const run = await play(input);
      const review = input.spec.review!;
      const everSeen = new Set(run.frames.flatMap((f) => [...readable(f)]));
      for (const word of [...words(review.text), ...words(review.author)]) {
        expect(everSeen.has(word), `${testCase.name}: "${word}" of the review never shows`).toBe(true);
      }
      // From the first word of the review to the closing card, the viewer gets at least the base reading time.
      const shown = run.frames.filter((f) => words(review.text).some((w) => readable(f).has(w)));
      const span = shown[shown.length - 1].t - shown[0].t;
      expect(span, testCase.name).toBeGreaterThanOrEqual(wordCount(review.text) / READ_WPS);
    }
  });

  it("never makes up a review: without one, review spotlight shows the photo reel and no quote", async () => {
    const input = inputFor("review_spotlight", { ...CASES[0], spec: { review: null } });
    const run = await play(input);
    const drawn = new Set(run.frames.flatMap((f) => f.texts.flatMap((d) => words(d.text))));
    expect(drawn.has("review")).toBe(false);
    expect(drawn.has("google")).toBe(false);
    expectClosingCard(run, input, "review_spotlight without a review");
  });

  it("holds every tip on screen for at least its reading time", async () => {
    for (const testCase of CASES) {
      const input = inputFor("tips", testCase);
      const run = await play(input);
      for (const tip of input.spec.bullets) {
        // Short tips get the minimum hold; long ones at least their words at the base reading speed.
        const needed = Math.min(2.2, wordCount(tip) / READ_WPS);
        expect(secondsReadable(run, tip), `${testCase.name}: "${tip}"`).toBeGreaterThanOrEqual(needed - 1 / SAMPLE_FPS);
      }
    }
  });

  it("labels a pair as before and after, a single photo only as the result, and nothing without photos", async () => {
    const labels = async (photoCount: number) => {
      const run = await play(inputFor("before_after_reveal", { ...CASES[0], photos: photoCount }));
      return new Set(run.frames.flatMap((f) => f.texts.map((d) => d.text.toLowerCase())));
    };
    const pair = await labels(2);
    expect(pair.has("before") && pair.has("after")).toBe(true);
    const single = await labels(1);
    expect(single.has("before") || single.has("after")).toBe(false);
    expect(single.has("result")).toBe(true);
    const none = await labels(0);
    expect(none.has("before") || none.has("after") || none.has("result")).toBe(false);
  });
});

// ───────────────────────────── Encoding ─────────────────────────────

const run = promisify(execFile);
const ffmpeg = ffmpegPath();

/** Mean loudness of the file's audio in dB, or null when it has no audio stream. */
async function meanVolume(file: string): Promise<number | null> {
  const { stderr } = await run(ffmpeg!, ["-hide_banner", "-i", file, "-af", "volumedetect", "-vn", "-f", "null", "-"]);
  if (!/Audio:/.test(stderr)) return null;
  const match = /mean_volume:\s*(-?[\d.]+|-inf) dB/.exec(stderr);
  if (!match) return null;
  return match[1] === "-inf" ? -Infinity : Number(match[1]);
}

describe.skipIf(!ffmpeg)("video encoding", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "tq-video-test-"));
    // Small frames keep the encode quick; layout scales with the frame.
    process.env.VIDEO_HEIGHT = "640";
    resetEnvCache();
  });
  afterAll(async () => {
    delete process.env.VIDEO_HEIGHT;
    resetEnvCache();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("writes an H.264 MP4 with an audible soundtrack, its stated length and a poster", { timeout: 120_000 }, async () => {
    const video = await renderVideo(inputFor("before_after_reveal", CASES[0]));
    expect(video.mime).toBe("video/mp4");
    expect(video.data.subarray(4, 8).toString("ascii")).toBe("ftyp");
    expect([video.width, video.height]).toEqual([360, 640]);
    expect(video.durationMs).toBeGreaterThanOrEqual(8000);
    expect(video.durationMs).toBeLessThanOrEqual(24_000);
    const poster = await sharp(video.poster).metadata();
    expect([poster.format, poster.width, poster.height]).toEqual(["jpeg", 360, 640]);

    const file = path.join(dir, "music.mp4");
    await fs.writeFile(file, video.data);
    const volume = await meanVolume(file);
    expect(volume).not.toBeNull();
    expect(volume!).toBeGreaterThan(-30);
  });

  it("keeps a silent track when the spec asks for no music", { timeout: 120_000 }, async () => {
    const video = await renderVideo(inputFor("offer_promo", { ...CASES[0], spec: { music: "none" } }));
    const file = path.join(dir, "silent.mp4");
    await fs.writeFile(file, video.data);
    const volume = await meanVolume(file);
    expect(volume).not.toBeNull();
    expect(volume!).toBeLessThan(-60);
  });
});
