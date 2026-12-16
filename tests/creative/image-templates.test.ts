import { beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { CREATIVE_FORMATS, type CreativeFormat, type CreativeSpec, type FontPairId, type ImageTemplateId } from "@/lib/types";
import { cleanText, type Ctx, type Rect } from "@/server/creative/draw";
import { FONT_PAIRS } from "@/server/creative/fonts";
import { renderImage } from "@/server/creative/render-image";
import { createScene, loadAssets, storyLowerRight } from "@/server/creative/scene";
import { IMAGE_TEMPLATE_IDS, imageTemplate } from "@/server/creative/templates";
import type { RenderBrand, RenderInput, RenderPhotoInput } from "@/server/creative/types";

const TEMPLATES: ImageTemplateId[] = ["split", "before_after", "review", "collage", "offer", "checklist", "instant_quote", "service_area", "trust"];
const FORMATS = Object.keys(CREATIVE_FORMATS) as CreativeFormat[];

// ───────────────────────────── Fixtures ─────────────────────────────

const HEADLINE_70 = "Stop putting off the *roof repair* your home has needed for far too long";
const SUBHEAD_110 = "Send us a few photos today and get an honest price range by email in minutes, with no pushy sales calls. Ever.";
const CTA_24 = "Get a Free Roofing Quote";
const REVIEW_60 = "Fast, tidy and fair. We would hire them again in a heartbeat";
const REVIEW_420 =
  "We interviewed four contractors before choosing this team and it was the best decision we made all year. They showed up on time every single day, protected our floors, kept us updated with photos, and finished the whole kitchen two days ahead of schedule. The tile work is flawless and the cabinets line up perfectly. Our neighbours have already asked for their number. We would hire them again without a second thought.";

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
  template: "hero",
  angle: "offer",
  photoIds: [],
  headline: "Your dream kitchen starts with a *free quote*",
  subhead: "Tell us about your project and get a price range in about a minute.",
  cta: "Get My Free Quote",
  badge: "Free estimates",
  bullets: ["Kitchen remodels", "Bathroom remodels", "Custom cabinets"],
  review: { author: "Dana M.", text: "They finished our kitchen a week early and the crew left the house spotless every single day.", rating: 5, source: "google" },
  photoCaptions: [],
  music: "none",
  seed: 42,
};

interface Case {
  name: string;
  spec: Partial<CreativeSpec>;
  brand: Partial<Omit<RenderBrand, "logo">>;
  photos: number;
  logo: "none" | "square" | "wordmark";
}

const TYPICAL: Case = { name: "typical copy", spec: {}, brand: {}, photos: 2, logo: "none" };

const LONG: Case = {
  name: "longest copy, many photos, wordmark logo",
  spec: {
    headline: HEADLINE_70,
    subhead: SUBHEAD_110,
    cta: CTA_24,
    badge: "Spring booking now open",
    bullets: ["Shingles curling, cracked or missing", "Stains on the ceiling after rain", "Gutters pulling away from fascia", "Roof is more than 20 years old"],
    review: { author: "Christopher Montgomery-Hall", text: REVIEW_420, rating: 4.5, source: "facebook" },
  },
  brand: {
    name: "Hernandez & Sons Roofing and Exteriors",
    city: "Fort Lauderdale",
    licenseLine: "ROC #324571 · Licensed, bonded & insured in AZ and NM",
    displayUrl: "tradequotes.app/q/hernandez-and-sons-roofing",
    badges: ["Licensed & Insured", "Free Estimates", "5-Year Warranty", "Locally Owned"],
    fontPair: "friendly",
  },
  photos: 6,
  logo: "wordmark",
};

const SHORT: Case = {
  name: "shortest copy, one photo, no proof",
  spec: { headline: "Leaking roof", subhead: "", cta: "Book Now", badge: "", bullets: [], review: { author: "Al", text: REVIEW_60, rating: 5, source: "manual" } },
  brand: { name: "Apex HVAC", city: null, rating: null, licenseLine: null, badges: [], fontPair: "impact" },
  photos: 1,
  logo: "none",
};

const NO_PHOTOS_LIGHT: Case = {
  name: "no photos, very light brand colour, square logo",
  spec: { review: null },
  brand: { colors: { primary: "#fde68a", accent: "#fbbf24", ink: "#1c1917", paper: "#fffdf5" }, rating: null, fontPair: "classic" },
  photos: 0,
  logo: "square",
};

const DARK: Case = {
  name: "very dark brand colours, four bullets",
  spec: { bullets: ["Round Rock", "Cedar Park", "Pflugerville", "Georgetown"] },
  brand: { colors: { primary: "#0a0a0a", accent: "#1f2937", ink: "#030712", paper: "#f3f4f6" }, rating: { value: 4.6, count: 1 }, fontPair: "editorial" },
  photos: 3,
  logo: "none",
};

const CASES = [TYPICAL, LONG, SHORT, NO_PHOTOS_LIGHT, DARK];

let photos: RenderPhotoInput[] = [];
let logos: Record<Case["logo"], Buffer | null> = { none: null, square: null, wordmark: null };

/** Small two-tone pictures: enough for the renderer to decode, crop and blur, and quick to make. */
async function tinyPhoto(index: number): Promise<RenderPhotoInput> {
  const landscape = index % 2 === 0;
  const width = landscape ? 96 : 64;
  const height = landscape ? 64 : 96;
  const hue = (index * 67) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="hsl(${hue} 45% 55%)"/><rect y="${height * 0.6}" width="100%" height="${height * 0.4}" fill="hsl(${hue} 30% 30%)"/></svg>`;
  return { id: `photo_${index}`, data: await sharp(Buffer.from(svg)).jpeg().toBuffer() };
}

beforeAll(async () => {
  photos = await Promise.all(Array.from({ length: 6 }, (_, i) => tinyPhoto(i)));
  const png = (w: number, h: number, fill: string) => sharp({ create: { width: w, height: h, channels: 4, background: fill } }).png().toBuffer();
  logos = { none: null, square: await png(60, 60, "#c2410c"), wordmark: await png(200, 50, "#14532d") };
});

function inputFor(template: ImageTemplateId, testCase: Case, fontPair?: FontPairId): RenderInput {
  const brand: RenderBrand = { ...BRAND, ...testCase.brand, logo: logos[testCase.logo] };
  if (fontPair) brand.fontPair = fontPair;
  return { spec: { ...SPEC, ...testCase.spec, template }, brand, photos: photos.slice(0, testCase.photos) };
}

// ───────────────────────────── Instrumented drawing ─────────────────────────────

interface Drawn {
  text: string;
  box: Rect;
}

interface Recording {
  safe: Rect;
  W: number;
  H: number;
  texts: Drawn[];
  /** Where the logo and the QR code were painted. */
  marks: { kind: "logo" | "qr"; box: Rect }[];
}

/** Bounding box of a user-space rect after the context's current transform. */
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

/**
 * Draws a template the way `renderImage` does, but records every piece of
 * text and every logo / QR placement so layout rules can be asserted without
 * comparing pixels.
 */
async function record(input: RenderInput, format: CreativeFormat): Promise<Recording> {
  const template = imageTemplate(input.spec.template);
  const assets = await loadAssets(input, CREATIVE_FORMATS[format], { photoCount: template.photoCount, blur: template.needsBlur, qr: template.needsQr });
  const { scene } = createScene(input, format, assets);
  const { ctx } = scene;
  const texts: Drawn[] = [];
  const marks: Recording["marks"] = [];

  const fillText = ctx.fillText.bind(ctx);
  ctx.fillText = (text: string, x: number, y: number, maxWidth?: number) => {
    const m = ctx.measureText(text);
    texts.push({ text, box: deviceBox(ctx, { x, y: y - m.actualBoundingBoxAscent, w: m.width, h: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent }) });
    fillText(text, x, y, maxWidth);
  };
  const drawImage = ctx.drawImage.bind(ctx) as (...args: unknown[]) => void;
  ctx.drawImage = ((...args: unknown[]) => {
    const [image, x, y, w, h] = args;
    const kind = image === scene.logo ? "logo" : image === scene.qr ? "qr" : null;
    if (kind && typeof x === "number" && typeof y === "number" && typeof w === "number" && typeof h === "number") {
      marks.push({ kind, box: deviceBox(ctx, { x, y, w, h }) });
    }
    drawImage(...args);
  }) as typeof ctx.drawImage;

  template.draw(scene);
  return { safe: scene.safe, W: scene.W, H: scene.H, texts, marks };
}

const TOLERANCE = 1.5;
const right = (r: Rect) => r.x + r.w;
const bottom = (r: Rect) => r.y + r.h;
const inside = (inner: Rect, outer: Rect) =>
  inner.x >= outer.x - TOLERANCE && inner.y >= outer.y - TOLERANCE && right(inner) <= right(outer) + TOLERANCE && bottom(inner) <= bottom(outer) + TOLERANCE;
const overlap = (a: Rect, b: Rect) =>
  Math.min(right(a), right(b)) - Math.max(a.x, b.x) > TOLERANCE && Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y) > TOLERANCE;

/** Words as the renderer draws them: emphasis stars removed, case ignored (display fonts may be all caps). */
const words = (text: string) =>
  cleanText(text.replace(/\*/g, ""))
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

/**
 * Fixed wording the templates may add on their own: photo labels, the source
 * of a review, the rating row and list numbers. Anything else an ad shows has
 * to come from the contractor's spec or brand, so a template that starts
 * inventing copy fails here.
 */
const TEMPLATE_WORDS = ["before", "after", "the", "result", "google", "facebook", "customer", "review", "reviews", "·", "1", "2", "3", "4"];

function allowedWords(input: RenderInput): Set<string> {
  const { spec, brand } = input;
  // A quote-page address too long for one line is broken after its last slash.
  const slash = brand.displayUrl.lastIndexOf("/") + 1;
  const url = [brand.displayUrl, brand.displayUrl.slice(0, slash), brand.displayUrl.slice(slash)];
  const sources = [spec.headline, spec.subhead, spec.cta, spec.badge, ...spec.bullets, brand.name, ...url, brand.city ?? "", brand.licenseLine ?? "", ...brand.badges];
  if (spec.review) sources.push(spec.review.text, spec.review.author);
  const allowed = new Set([...sources.flatMap(words), ...TEMPLATE_WORDS]);
  if (brand.rating) {
    allowed.add(brand.rating.value.toFixed(1));
    allowed.add(String(brand.rating.count));
  }
  // Monogram drawn when the business has no logo.
  const initials = brand.name
    .split(/\s+/)
    .filter((w) => /[a-z0-9]/i.test(w[0] ?? ""))
    .slice(0, 2)
    .map((w) => w[0].toLowerCase())
    .join("");
  allowed.add(initials);
  return allowed;
}

/**
 * Two templates hand over to the hero layout when their own subject is missing
 * (no review to quote, no photos to compare). That layout belongs to the hero
 * template and does not keep clear of the vertical-video button column, so the
 * rule is not applied to it here.
 */
function drawsHeroInstead(input: RenderInput): boolean {
  return (input.spec.template === "review" && !input.spec.review) || (input.spec.template === "before_after" && input.photos.length === 0);
}

function expectSoundLayout(rec: Recording, input: RenderInput, label: string): void {
  const story = storyLowerRight(rec.W, rec.H);
  const isStory = rec.H / rec.W > 1.6 && !drawsHeroInstead(input);
  const allowed = allowedWords(input);
  const drawnWords = new Set(rec.texts.flatMap((t) => words(t.text)));

  for (const t of rec.texts) {
    expect(inside(t.box, rec.safe), `${label}: "${t.text}" leaves the safe area`).toBe(true);
    if (isStory && bottom(t.box) > story.belowY) {
      expect(right(t.box), `${label}: "${t.text}" runs under the vertical-video button column`).toBeLessThanOrEqual(story.maxX + TOLERANCE);
    }
    for (const word of words(t.text)) {
      expect(allowed.has(word), `${label}: drew "${t.text}", which is neither in the spec nor in the brand`).toBe(true);
    }
  }
  for (const mark of rec.marks) {
    expect(inside(mark.box, rec.safe), `${label}: the ${mark.kind} leaves the safe area`).toBe(true);
  }
  for (let i = 0; i < rec.texts.length; i++) {
    for (let j = i + 1; j < rec.texts.length; j++) {
      const a = rec.texts[i];
      const b = rec.texts[j];
      expect(overlap(a.box, b.box), `${label}: "${a.text}" overlaps "${b.text}"`).toBe(false);
    }
  }
  // The headline and the button are never dropped or cut short, whatever else has to give. The one
  // exception: on a review ad the customer's words are the headline, and the spec's own headline
  // gives way when a long review needs the room.
  const quotesReview = input.spec.template === "review" && input.spec.review !== null;
  const required = quotesReview ? words(input.spec.cta) : [...words(input.spec.headline), ...words(input.spec.cta)];
  for (const word of required) {
    expect(drawnWords.has(word), `${label}: "${word}" from the headline or button is missing`).toBe(true);
  }
}

// ───────────────────────────── Tests ─────────────────────────────

describe("still ad templates", () => {
  it("registers every still template under its own id", () => {
    for (const id of TEMPLATES) {
      expect(IMAGE_TEMPLATE_IDS).toContain(id);
      expect(imageTemplate(id).id).toBe(id);
    }
  });

  it("uses fixtures at the documented copy limits", () => {
    expect(HEADLINE_70.replace(/\*/g, "")).toHaveLength(70);
    expect(SUBHEAD_110).toHaveLength(110);
    expect(CTA_24).toHaveLength(24);
    expect(REVIEW_60).toHaveLength(60);
    expect(REVIEW_420).toHaveLength(420);
  });

  describe.each(TEMPLATES)("%s", (template) => {
    it("renders a JPEG of the right size in every format, with typical and stress copy", async () => {
      // Rendered together: JPEG encoding runs off the main thread, which keeps this suite quick.
      await Promise.all(
        FORMATS.flatMap((format) =>
          [TYPICAL, LONG].map(async (testCase) => {
            const image = await renderImage(inputFor(template, testCase), format);
            const meta = await sharp(image.data).metadata();
            const expected = [CREATIVE_FORMATS[format].width, CREATIVE_FORMATS[format].height];
            expect(meta.format, format).toBe("jpeg");
            expect([meta.width, meta.height], format).toEqual(expected);
            expect([image.width, image.height], format).toEqual(expected);
          }),
        ),
      );
    });

    it.each(CASES)("keeps text legible, unclipped and inside the safe area: $name", async (testCase) => {
      for (const format of FORMATS) {
        const input = inputFor(template, testCase);
        expectSoundLayout(await record(input, format), input, `${template} ${format}`);
      }
    });

    it("lays out the longest copy in every font pair", async () => {
      for (const fontPair of Object.keys(FONT_PAIRS) as FontPairId[]) {
        for (const format of FORMATS) {
          const input = inputFor(template, LONG, fontPair);
          expectSoundLayout(await record(input, format), input, `${template} ${format} ${fontPair}`);
        }
      }
    });
  });

  it("shows a review in full, with its author, and never truncates it", async () => {
    for (const testCase of [TYPICAL, LONG, SHORT]) {
      for (const format of FORMATS) {
        const input = inputFor("review", testCase);
        const drawn = new Set((await record(input, format)).texts.flatMap((t) => words(t.text)));
        const review = input.spec.review!;
        for (const word of [...words(review.text), ...words(review.author)]) {
          expect(drawn.has(word), `review ${format}: "${word}" is missing`).toBe(true);
        }
      }
    }
  });

  it("draws no review text when the spec has no review", async () => {
    const input = inputFor("review", { ...TYPICAL, spec: { review: null } });
    for (const format of FORMATS) {
      const drawn = (await record(input, format)).texts.map((t) => t.text.toLowerCase());
      expect(drawn).not.toContain("review");
      expect(drawn.some((t) => t.includes("google"))).toBe(false);
    }
  });

  it("labels two photos as before and after, and a single photo only as the result", async () => {
    const labels = async (photoCount: number) => {
      const input = inputFor("before_after", { ...TYPICAL, photos: photoCount });
      return new Set((await record(input, "portrait")).texts.map((t) => t.text.toLowerCase()));
    };
    const pair = await labels(2);
    expect(pair.has("before") && pair.has("after")).toBe(true);
    const single = await labels(1);
    expect(single.has("before") || single.has("after")).toBe(false);
    expect(single.has("result")).toBe(true);
    const none = await labels(0);
    expect(none.has("before") || none.has("after") || none.has("result")).toBe(false);
  });

  it("puts a scannable QR code on instant-quote ads except in vertical video", async () => {
    const input = inputFor("instant_quote", TYPICAL);
    for (const format of FORMATS) {
      const rec = await record(input, format);
      const qr = rec.marks.filter((m) => m.kind === "qr");
      if (format === "story") {
        expect(qr).toHaveLength(0);
      } else {
        expect(qr).toHaveLength(1);
        // Phone cameras need the code reasonably large: at least a tenth of the short side.
        expect(Math.min(qr[0].box.w, qr[0].box.h)).toBeGreaterThanOrEqual(Math.min(rec.W, rec.H) * 0.1);
        expect(rec.texts.map((t) => t.text).join(" ")).toContain(input.brand.displayUrl);
      }
    }
  });
});
