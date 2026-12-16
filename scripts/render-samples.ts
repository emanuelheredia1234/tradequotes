/**
 * Renders every ad template with sample photos so the designs can be reviewed by eye.
 *
 *   npm run samples -- <photo-dir> [--only hero,split] [--formats portrait,story] [--video] [--brand 0]
 *
 * Output goes to .tmp/samples (ignored by git).
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { CREATIVE_FORMATS, type CreativeFormat, type CreativeSpec, type FontPairId } from "@/lib/types";
import { renderImage } from "@/server/creative/render-image";
import { IMAGE_TEMPLATE_IDS, VIDEO_TEMPLATE_IDS } from "@/server/creative/templates";
import type { RenderBrand, RenderInput } from "@/server/creative/types";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf("--" + name);
  return i >= 0 ? (args[i + 1] ?? "") : null;
};
const photoDir = args.find((a) => !a.startsWith("--") && fs.existsSync(a) && fs.statSync(a).isDirectory());
if (!photoDir) {
  console.error("Usage: npm run samples -- <photo-dir> [--only a,b] [--formats portrait,story] [--video] [--brand n]");
  process.exit(1);
}
const only = flag("only")?.split(",").filter(Boolean);
const formats = (flag("formats")?.split(",").filter(Boolean) as CreativeFormat[] | undefined) ?? ["portrait", "square", "story", "landscape"];
const out = path.join(process.cwd(), ".tmp", "samples");
fs.mkdirSync(out, { recursive: true });

const BRANDS: (Omit<RenderBrand, "logo"> & { fontPair: FontPairId })[] = [
  {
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
  },
  {
    name: "Evergreen Lawn & Landscape",
    phone: "(303) 555-0188",
    displayUrl: "tradequotes.app/q/evergreen",
    quoteUrl: "https://tradequotes.app/q/evergreen",
    city: "Denver",
    colors: { primary: "#1f6f43", accent: "#f4c430", ink: "#10201a", paper: "#fbfaf5" },
    fontPair: "modern",
    tagline: "Yards worth coming home to",
    badges: ["Free Estimates", "Locally Owned"],
    rating: null,
    licenseLine: null,
  },
  {
    name: "Harbor & Pine Painting Co.",
    phone: null,
    displayUrl: "tradequotes.app/q/harbor-pine",
    quoteUrl: "https://tradequotes.app/q/harbor-pine",
    city: "Portland",
    colors: { primary: "#7a1f2b", accent: "#e8b04a", ink: "#1c1412", paper: "#fff8ee" },
    fontPair: "editorial",
    tagline: "Colour that lasts",
    badges: ["Licensed & Insured", "Free Colour Consult", "Family Owned"],
    rating: { value: 4.8, count: 64 },
    licenseLine: "CCB #214590",
  },
];

const SPEC: CreativeSpec = {
  template: "hero",
  angle: "offer",
  photoIds: [],
  headline: "Your dream kitchen starts with a *free quote*",
  subhead: "Tell us about your project and get a price range in about a minute.",
  cta: "Get My Free Quote",
  badge: "Free estimates",
  bullets: ["Cabinets that stick or sag", "Counters stained or chipped", "Not enough storage or light"],
  review: { author: "Dana M.", text: "They finished our kitchen a week early and the crew left the house spotless every single day. Could not be happier.", rating: 5, source: "google" },
  photoCaptions: ["Kitchen remodel", "Walk-in shower", "Custom vanity", "Exterior repaint"],
  music: "upbeat",
  seed: 42,
};

async function main() {
  const files = fs
    .readdirSync(photoDir!)
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
    .sort();
  if (!files.length) throw new Error("No photos found in " + photoDir);
  const photos = files.map((f, i) => ({ id: "p" + i, data: fs.readFileSync(path.join(photoDir!, f)) }));
  const brandIndex = Number(flag("brand") ?? 0) % BRANDS.length;
  const brand: RenderBrand = { ...BRANDS[brandIndex], logo: null };

  const templates = IMAGE_TEMPLATE_IDS.filter((t) => !only || only.includes(t));
  for (const template of templates) {
    const tiles: { file: string; format: CreativeFormat }[] = [];
    for (const format of formats) {
      const input: RenderInput = { spec: { ...SPEC, template }, brand, photos };
      const started = Date.now();
      const image = await renderImage(input, format);
      const file = path.join(out, `${template}-${format}-b${brandIndex}.jpg`);
      fs.writeFileSync(file, image.data);
      tiles.push({ file, format });
      console.log(`${template} ${format}: ${image.width}x${image.height} ${(image.data.length / 1024).toFixed(0)} KB in ${Date.now() - started} ms`);
    }
    // Contact sheet: every format side by side at the same height.
    const height = 900;
    const resized = await Promise.all(
      tiles.map(async (t) => {
        const f = CREATIVE_FORMATS[t.format];
        const width = Math.round((f.width / f.height) * height);
        return { width, data: await sharp(t.file).resize({ width, height }).toBuffer() };
      }),
    );
    const gap = 24;
    const totalW = resized.reduce((s, r) => s + r.width, 0) + gap * (resized.length + 1);
    let x = gap;
    const composites = resized.map((r) => {
      const c = { input: r.data, left: x, top: gap };
      x += r.width + gap;
      return c;
    });
    const sheet = path.join(out, `sheet-${template}-b${brandIndex}.jpg`);
    await sharp({ create: { width: totalW, height: height + gap * 2, channels: 3, background: "#2a2d33" } })
      .composite(composites)
      .jpeg({ quality: 82 })
      .toFile(sheet);
    console.log("  sheet → " + sheet);
  }

  if (args.includes("--video")) {
    const { renderVideo } = await import("@/server/creative/render-video");
    for (const template of VIDEO_TEMPLATE_IDS.filter((t) => !only || only.includes(t))) {
      const started = Date.now();
      const video = await renderVideo({ spec: { ...SPEC, template }, brand, photos });
      const file = path.join(out, `${template}-b${brandIndex}.mp4`);
      fs.writeFileSync(file, video.data);
      fs.writeFileSync(file.replace(/\.mp4$/, "-poster.jpg"), video.poster);
      console.log(`${template}: ${(video.durationMs / 1000).toFixed(1)} s, ${(video.data.length / 1024 / 1024).toFixed(1)} MB in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
