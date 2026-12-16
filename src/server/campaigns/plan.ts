import "server-only";
import { z } from "zod";
import { randomSeed } from "@/lib/ids";
import { truncate } from "@/lib/format";
import type { AdAngleKind, CreativeCopy, CreativeSpec, ImageTemplateId, Review, VideoTemplateId } from "@/lib/types";
import { AiUnavailableError, aiAvailable, generateStructured } from "../ai/client";
import { logger } from "../log";
import { getPack } from "../trades";
import type { Asset, Business, Service } from "../db/schema";
import { adFacts, cleanCaption, cleanHashtags, safeLine, type AdFacts } from "./guard";

const log = logger("campaign-plan");

export interface PlannedCreative {
  kind: "image" | "video";
  spec: CreativeSpec;
  copy: CreativeCopy;
}

export interface CampaignPlan {
  source: "ai" | "rules";
  audience: string;
  strategy: string;
  creatives: PlannedCreative[];
}

export interface PlanInput {
  business: Business;
  services: Service[];
  /** Work photos with their analysis, best first. */
  photos: Asset[];
  images: number;
  videos: number;
  /** Month 1-12, for seasonal hooks. */
  month: number;
}

const IMAGE_TEMPLATES: ImageTemplateId[] = ["hero", "split", "before_after", "review", "collage", "offer", "checklist", "instant_quote", "service_area", "trust"];
const VIDEO_TEMPLATES: VideoTemplateId[] = ["showcase", "before_after_reveal", "offer_promo", "review_spotlight", "tips"];
const ANGLES: AdAngleKind[] = ["offer", "proof", "urgency", "seasonal", "education", "before_after", "local", "pain_point"];

const LIMITS = { headline: 60, subhead: 110, cta: 24, badge: 22, bullet: 60, photoCaption: 28, caption: 900, shortCaption: 240, title: 90, alt: 300 };

interface Material {
  facts: AdFacts;
  /** Photos that can stand alone in an ad (finished work, decent quality). */
  showable: Asset[];
  /** Real before/after pairs: [before, after]. */
  pairs: [Asset, Asset][];
  reviews: Review[];
  offer: { title: string; details: string } | null;
  areas: string[];
  badges: string[];
  city: string | null;
}

function gatherMaterial(input: PlanInput): Material {
  const { business, photos } = input;
  const facts = adFacts(business);
  const byId = new Map(photos.map((p) => [p.id, p]));
  const pairs: [Asset, Asset][] = [];
  const used = new Set<string>();
  for (const photo of photos) {
    const pairId = photo.analysis?.pairId;
    if (!pairId || used.has(photo.id) || used.has(pairId)) continue;
    const other = byId.get(pairId);
    if (!other) continue;
    const before = photo.analysis?.stage === "before" ? photo : other.analysis?.stage === "before" ? other : null;
    const after = before === photo ? other : before === other ? photo : null;
    if (before && after) {
      pairs.push([before, after]);
      used.add(before.id);
      used.add(after.id);
    }
  }
  const showable = photos
    .filter((p) => p.analysis?.stage !== "before" && (p.analysis?.quality ?? 3) >= 2)
    .sort((a, b) => (b.analysis?.quality ?? 3) - (a.analysis?.quality ?? 3));
  const today = new Date().toISOString().slice(0, 10);
  const offer = business.profile.offers.find((o) => o.title.trim() && (!o.expires || o.expires >= today)) ?? null;
  return {
    facts,
    showable,
    pairs,
    reviews: business.profile.reviews.filter((r) => r.rating >= 4 && r.text.trim().length >= 30),
    offer: offer ? { title: offer.title.trim(), details: offer.details.trim() } : null,
    areas: business.profile.serviceAreas.map((a) => a.trim()).filter(Boolean).slice(0, 6),
    badges: facts.badges,
    city: business.city,
  };
}

/** Which templates the business actually has the material for. */
function availableTemplates(m: Material): { image: ImageTemplateId[]; video: VideoTemplateId[] } {
  const image: ImageTemplateId[] = ["instant_quote", "checklist"];
  const video: VideoTemplateId[] = ["tips"];
  if (m.showable.length >= 1) image.push("hero", "split");
  if (m.showable.length >= 3) image.push("collage");
  if (m.pairs.length >= 1) image.push("before_after");
  if (m.reviews.length >= 1) image.push("review");
  if (m.offer) image.push("offer");
  if (m.areas.length >= 2 || m.city) image.push("service_area");
  if (m.badges.length >= 2) image.push("trust");
  if (m.showable.length >= 2) video.push("showcase");
  if (m.pairs.length >= 1) video.push("before_after_reveal");
  if (m.reviews.length >= 1 && m.showable.length >= 1) video.push("review_spotlight");
  if (m.offer) video.push("offer_promo");
  return { image, video };
}

const photoLabel = (p: Asset) => p.analysis?.caption?.trim() || "job photo";

// ───────────────────────────── Rule-based plan ─────────────────────────────

function ruleCopy(business: Business, headline: string, subhead: string, hashtags: string[], alt: string, facts: AdFacts): CreativeCopy {
  const plain = headline.replace(/\*/g, "");
  // A headline that already ends a sentence ("Leaking roof?") must not gain a full stop.
  const opener = /[.?!]$/.test(plain) ? plain : `${plain}.`;
  const where = business.city ? ` in ${business.city}` : "";
  const caption = cleanCaption(`${opener} ${subhead} See your price range online in about a minute, then pick a time that suits you. ${business.name}${where}.`, facts);
  return {
    caption,
    shortCaption: truncate(cleanCaption(`${opener} ${subhead}`, facts), LIMITS.shortCaption),
    title: truncate(`${plain} | ${business.name}`, LIMITS.title),
    hashtags: cleanHashtags(hashtags, 6),
    altText: truncate(alt, LIMITS.alt),
  };
}

function rulePlan(input: PlanInput, m: Material): CampaignPlan {
  const { business } = input;
  const pack = getPack(business.tradeId);
  const facts = m.facts;
  const available = availableTemplates(m);
  // Pack copy that claims something this business has not confirmed (for example "free") is skipped.
  const angles = pack.adAngles.filter((a) => safeLine(a.headline, facts, "") !== "" && safeLine(a.subhead, facts, "x") !== "x" && safeLine(a.cta, facts, "") !== "");
  const angle = (kind: AdAngleKind) => angles.find((a) => a.kind === kind) ?? angles[0] ?? { kind, headline: "See your price range online", subhead: "Answer a few quick questions about your project.", cta: "Get My Estimate" };
  const season = pack.seasonalHooks.find((h) => h.months.includes(input.month));
  const tips = pack.faq.slice(0, 4).map((f) => truncate(f.q.replace(/\?$/, ""), LIMITS.bullet));
  const badge = facts.freeEstimates ? "Free estimates" : "";
  let photoCursor = 0;
  const nextPhotos = (n: number) => {
    const out: Asset[] = [];
    for (let i = 0; i < n && m.showable.length; i++) out.push(m.showable[(photoCursor + i) % m.showable.length]);
    photoCursor += n;
    return out;
  };

  const base = (template: CreativeSpec["template"], kind: AdAngleKind, photos: Asset[], over: Partial<CreativeSpec> = {}): CreativeSpec => {
    const a = angle(kind);
    return {
      template,
      angle: kind,
      photoIds: photos.map((p) => p.id),
      headline: a.headline,
      subhead: a.subhead,
      cta: a.cta,
      badge,
      bullets: [],
      review: null,
      photoCaptions: photos.map((p) => truncate(photoLabel(p), LIMITS.photoCaption)),
      music: "upbeat",
      seed: randomSeed(),
      ...over,
    };
  };
  const make = (kind: "image" | "video", spec: CreativeSpec): PlannedCreative => {
    const alt = spec.photoIds.length ? `${business.name}: ${spec.photoCaptions.filter(Boolean).join(", ") || "recent work"}. Text: ${spec.headline.replace(/\*/g, "")}.` : `${business.name}. Text: ${spec.headline.replace(/\*/g, "")}.`;
    return { kind, spec, copy: ruleCopy(business, spec.headline, spec.subhead, pack.hashtags, alt, facts) };
  };

  // Priority order follows what tends to work for local trades: results first, then proof, then education.
  const imageQueue: (() => PlannedCreative | null)[] = [
    () => (available.image.includes("before_after") ? make("image", base("before_after", "before_after", m.pairs[0])) : null),
    () => (available.image.includes("hero") ? make("image", base("hero", "offer", nextPhotos(1))) : null),
    () => (available.image.includes("review") ? make("image", base("review", "proof", nextPhotos(1), { review: m.reviews[0] })) : null),
    () => make("image", base("instant_quote", "pain_point", nextPhotos(1))),
    () => (tips.length >= 3 ? make("image", base("checklist", "education", nextPhotos(1), { bullets: tips.slice(0, 4), headline: `Thinking about ${pack.name.toLowerCase()}?`, subhead: "Questions homeowners ask us most." })) : null),
    () => (available.image.includes("collage") ? make("image", base("collage", "proof", nextPhotos(4))) : null),
    () => (available.image.includes("offer") && m.offer ? make("image", base("offer", "offer", nextPhotos(1), { headline: truncate(m.offer.title, LIMITS.headline), subhead: truncate(m.offer.details, LIMITS.subhead), badge: "" })) : null),
    () => (available.image.includes("service_area") ? make("image", base("service_area", "local", nextPhotos(1), { bullets: m.areas.slice(0, 5) })) : null),
    () => (available.image.includes("trust") ? make("image", base("trust", "proof", nextPhotos(1))) : null),
    () => (available.image.includes("split") ? make("image", base("split", season ? "seasonal" : "urgency", nextPhotos(1), season ? { headline: truncate(season.hook, LIMITS.headline) } : {})) : null),
    () => (available.image.includes("before_after") && m.pairs[1] ? make("image", base("before_after", "before_after", m.pairs[1])) : null),
    () => (available.image.includes("hero") ? make("image", base("hero", "local", nextPhotos(1))) : null),
  ];
  const videoQueue: (() => PlannedCreative | null)[] = [
    () => (available.video.includes("showcase") ? make("video", base("showcase", "proof", nextPhotos(5))) : null),
    () => (available.video.includes("before_after_reveal") ? make("video", base("before_after_reveal", "before_after", m.pairs[0])) : null),
    () => (available.video.includes("review_spotlight") ? make("video", base("review_spotlight", "proof", nextPhotos(2), { review: m.reviews[0] })) : null),
    () => (tips.length >= 3 ? make("video", base("tips", "education", nextPhotos(4), { bullets: tips.slice(0, 4), headline: `Thinking about ${pack.name.toLowerCase()}?`, subhead: "Questions homeowners ask us most." })) : null),
    () => (available.video.includes("offer_promo") && m.offer ? make("video", base("offer_promo", "offer", nextPhotos(3), { headline: truncate(m.offer.title, LIMITS.headline), subhead: truncate(m.offer.details, LIMITS.subhead), badge: "" })) : null),
  ];
  const take = (queue: (() => PlannedCreative | null)[], n: number) => {
    const out: PlannedCreative[] = [];
    for (const build of queue) {
      if (out.length >= n) break;
      const item = build();
      if (item) out.push(item);
    }
    return out;
  };
  return {
    source: "rules",
    audience: `Homeowners${business.city ? " in and around " + business.city : ""} who need ${pack.name.toLowerCase()} work`,
    strategy: "Lead with finished work, back it with proof, and point every post to the instant estimate.",
    creatives: [...take(imageQueue, input.images), ...take(videoQueue, input.videos)],
  };
}

// ───────────────────────────── AI plan ─────────────────────────────

const aiCreative = z.object({
  kind: z.enum(["image", "video"]),
  template: z.string(),
  angle: z.enum(ANGLES as [AdAngleKind, ...AdAngleKind[]]),
  photo_ids: z.array(z.string()),
  headline: z.string().describe("On-image headline, at most 38 characters. Wrap the 1-3 most important words in *asterisks* to highlight them."),
  subhead: z.string().describe("On-image supporting line, at most 70 characters."),
  cta: z.string().describe("Button text, at most 22 characters."),
  badge: z.string().describe("Optional 1-3 word label above the headline. Empty string for none."),
  bullets: z.array(z.string()).describe("Only for checklist, tips and service_area templates: 3-4 short items."),
  photo_captions: z.array(z.string()).describe("Only for showcase: a 1-3 word label per photo, same order as photo_ids."),
  review_index: z.number().nullable().describe("Index into the provided reviews for review templates, otherwise null."),
  caption: z.string().describe("Post caption, 2-4 short sentences. The first sentence must work on its own. No links, no hashtags, no 'link in bio'."),
  short_caption: z.string().describe("One or two sentences, at most 220 characters. No links or hashtags."),
  title: z.string().describe("Title for platforms that need one, at most 80 characters."),
  hashtags: z.array(z.string()).describe("4-6 relevant hashtags without spaces."),
  alt_text: z.string().describe("Plain description of the image for screen readers, including the on-image text."),
});

const aiPlan = z.object({
  audience: z.string(),
  strategy: z.string().describe("One or two sentences on the approach, for the contractor."),
  creatives: z.array(aiCreative),
});

const SYSTEM = `You plan organic social media ads for a local contractor. The ads are rendered from the contractor's own job photos with text overlaid, and every ad sends homeowners to an online form that gives a price range in about a minute and lets them book a visit.

What works for local trades: real finished work, before and after, real customer reviews, useful how-to-choose content, and a clear single action. Write like a straight-talking local tradesperson: short, concrete, no hype, no exclamation marks, no emoji.

Hard rules (legal, not style):
- Use only facts given to you. Never invent prices, discounts, offers, guarantees, warranties, awards, statistics, years in business, licences, insurance, response times or reviews.
- "Free" may be used only if the facts say estimates are free. Offer templates only when a real offer is provided, using its wording.
- Review templates must point to one of the provided reviews by index; the review text is rendered verbatim by the app.
- Do not claim to be the best, cheapest, number one or top rated.
- Photo ids must come from the provided list, and each template needs the stated number of photos. A before/after template may only use a provided before/after pair, in that order.
- Stay within the character limits. Headlines are rendered large: fewer words are better.
- Vary the ads: different angles, different photos, different headlines.`;

function templateGuide(available: { image: ImageTemplateId[]; video: VideoTemplateId[] }): string {
  const notes: Record<string, string> = {
    hero: "image, 1 photo: full-bleed photo with headline, sub-head and button",
    split: "image, 1 photo: photo on top, brand-colour panel with text below",
    before_after: "image, 2 photos: one provided before/after pair",
    review: "image, 1 photo: a provided customer review is the hero (set review_index)",
    collage: "image, 3-4 photos: grid of recent jobs with a headline",
    offer: "image, 1 photo: the provided offer, in its own words",
    checklist: "image, 0-1 photo: educational list (3-4 bullets)",
    instant_quote: "image, 0-1 photo: promotes getting a price range online in about a minute",
    service_area: "image, 0-1 photo: where the business works (bullets = the provided areas)",
    trust: "image, 1 photo: the provided badges as proof points",
    showcase: "video, 3-5 photos: reel of finished jobs with a label per photo, then a call to action",
    before_after_reveal: "video, 2 photos: one provided before/after pair revealed with a wipe",
    offer_promo: "video, 1-3 photos: the provided offer animated",
    review_spotlight: "video, 1-2 photos: a provided review revealed line by line (set review_index)",
    tips: "video, 2-4 photos: educational list revealed one by one (3-4 bullets)",
  };
  return [...available.image, ...available.video].map((t) => `- ${t}: ${notes[t]}`).join("\n");
}

function buildPrompt(input: PlanInput, m: Material, available: { image: ImageTemplateId[]; video: VideoTemplateId[] }): string {
  const { business, services } = input;
  const pack = getPack(business.tradeId);
  const facts = m.facts;
  const lines = [
    `Business: ${business.name} (${pack.name})${business.city ? `, ${business.city}${business.region ? ", " + business.region : ""}` : ""}`,
    business.brand.tagline ? `Tagline: ${business.brand.tagline}` : "",
    business.brand.tone ? `Voice: ${business.brand.tone}` : "",
    business.profile.about ? `About: ${truncate(business.profile.about, 600)}` : "",
    business.profile.usps.length ? `Stated strengths: ${business.profile.usps.slice(0, 6).join("; ")}` : "",
    `Services: ${services.slice(0, 10).map((s) => s.name).join(", ")}`,
    "",
    "Confirmed facts you may use:",
    `- Estimates are free: ${facts.freeEstimates ? "yes" : "NOT confirmed (do not say free)"}`,
    `- Licensed: ${facts.licensed ? "yes" : "not confirmed"}; insured: ${facts.insured ? "yes" : "not confirmed"}`,
    `- Emergency / same-day service: ${facts.emergencyService ? "yes" : "not confirmed"}`,
    `- Years in business: ${facts.yearsInBusiness ?? "not confirmed"}`,
    `- Badges: ${m.badges.length ? m.badges.join(", ") : "none"}`,
    `- Service areas: ${m.areas.length ? m.areas.join(", ") : (m.city ?? "not given")}`,
    m.offer ? `- Current offer: "${m.offer.title}" - ${m.offer.details}` : "- Current offer: none (do not use offer templates)",
    "",
    m.reviews.length ? "Customer reviews (verbatim; refer to them by index):\n" + m.reviews.slice(0, 5).map((r, i) => `[${i}] ${r.author}: "${truncate(r.text, 300)}"`).join("\n") : "Customer reviews: none",
    "",
    "Photos (id: what it shows):",
    ...m.showable.slice(0, 24).map((p) => `- ${p.id}: ${photoLabel(p)} (quality ${p.analysis?.quality ?? 3}/5${p.analysis?.stage ? ", " + p.analysis.stage : ""})`),
    m.pairs.length ? "Before/after pairs (before id, after id):\n" + m.pairs.slice(0, 4).map(([b, a]) => `- ${b.id}, ${a.id}: ${photoLabel(a)}`).join("\n") : "Before/after pairs: none",
    "",
    "Templates you may use:",
    templateGuide(available),
    "",
    `Season: month ${input.month}. Seasonal ideas for this trade: ${pack.seasonalHooks.filter((h) => h.months.includes(input.month)).map((h) => h.hook).join("; ") || "none"}`,
    "",
    `Plan exactly ${input.images} image ads and ${input.videos} video ads (fewer only if the material does not allow it).`,
  ];
  return lines.filter((l) => l !== "").join("\n");
}

function validateAi(input: PlanInput, m: Material, available: { image: ImageTemplateId[]; video: VideoTemplateId[] }, raw: z.infer<typeof aiPlan>): PlannedCreative[] {
  const { business } = input;
  const pack = getPack(business.tradeId);
  const facts = m.facts;
  const byId = new Map(input.photos.map((p) => [p.id, p]));
  const fallback = pack.adAngles[0] ?? { headline: "See your price range online", subhead: "Answer a few quick questions about your project.", cta: "Get My Estimate" };
  const out: PlannedCreative[] = [];
  for (const c of raw.creatives) {
    const isVideo = (VIDEO_TEMPLATES as string[]).includes(c.template);
    const isImage = (IMAGE_TEMPLATES as string[]).includes(c.template);
    if (!isVideo && !isImage) continue;
    const template = c.template as ImageTemplateId | VideoTemplateId;
    if (isVideo ? !available.video.includes(template as VideoTemplateId) : !available.image.includes(template as ImageTemplateId)) continue;

    let photos = c.photo_ids.map((id) => byId.get(id)).filter((p): p is Asset => Boolean(p));
    if (template === "before_after" || template === "before_after_reveal") {
      const pair = m.pairs.find(([b, a]) => photos.some((p) => p.id === b.id) && photos.some((p) => p.id === a.id)) ?? m.pairs[0];
      if (!pair) continue;
      photos = [...pair];
    }
    const needs: Record<string, number> = { hero: 1, split: 1, review: 1, collage: 3, offer: 1, trust: 1, showcase: 2, review_spotlight: 1 };
    if (photos.length < (needs[template] ?? 0)) {
      photos = [...photos, ...m.showable.filter((p) => !photos.includes(p))].slice(0, Math.max(needs[template] ?? 0, photos.length));
      if (photos.length < (needs[template] ?? 0)) continue;
    }

    let review: Review | null = null;
    if (template === "review" || template === "review_spotlight") {
      review = (c.review_index !== null ? m.reviews[c.review_index] : null) ?? m.reviews[0] ?? null;
      if (!review) continue;
    }
    const isOffer = template === "offer" || template === "offer_promo";
    if (isOffer && !m.offer) continue;

    const headline = isOffer && m.offer ? truncate(m.offer.title, LIMITS.headline) : truncate(safeLine(c.headline, facts, fallback.headline), LIMITS.headline);
    const subhead = isOffer && m.offer ? truncate(m.offer.details, LIMITS.subhead) : truncate(safeLine(c.subhead, facts, fallback.subhead), LIMITS.subhead);
    const bullets =
      template === "service_area"
        ? m.areas.slice(0, 5)
        : c.bullets
            .map((b) => safeLine(b, facts, ""))
            .filter(Boolean)
            .map((b) => truncate(b, LIMITS.bullet))
            .slice(0, 4);
    if ((template === "checklist" || template === "tips") && bullets.length < 3) continue;

    const spec: CreativeSpec = {
      template,
      angle: c.angle,
      photoIds: photos.map((p) => p.id),
      headline,
      subhead,
      cta: truncate(safeLine(c.cta, facts, fallback.cta), LIMITS.cta),
      badge: truncate(safeLine(c.badge, facts, ""), LIMITS.badge),
      bullets,
      review,
      photoCaptions: photos.map((p, i) => truncate(safeLine(c.photo_captions[i] ?? "", facts, photoLabel(p)), LIMITS.photoCaption)),
      music: "upbeat",
      seed: randomSeed(),
    };
    const caption = truncate(cleanCaption(c.caption, facts), LIMITS.caption);
    const copy: CreativeCopy = {
      caption: caption || cleanCaption(`${headline.replace(/\*/g, "")}. ${subhead}`, facts),
      shortCaption: truncate(cleanCaption(c.short_caption, facts) || headline.replace(/\*/g, ""), LIMITS.shortCaption),
      title: truncate(safeLine(c.title, facts, `${headline.replace(/\*/g, "")} | ${business.name}`), LIMITS.title),
      hashtags: cleanHashtags(c.hashtags.length ? c.hashtags : pack.hashtags, 6),
      altText: truncate(c.alt_text.trim() || `${business.name}: ${headline.replace(/\*/g, "")}`, LIMITS.alt),
    };
    out.push({ kind: isVideo ? "video" : "image", spec, copy });
  }
  return out;
}

/**
 * Plans a set of ads from what the business really has (photos, reviews,
 * offers, areas). Uses the language model when available and always falls
 * back to a rule-based plan built from the trade pack.
 */
export async function planCampaign(input: PlanInput): Promise<CampaignPlan> {
  const material = gatherMaterial(input);
  const rules = rulePlan(input, material);
  if (!aiAvailable()) return rules;
  const available = availableTemplates(material);
  try {
    const result = await generateStructured({ purpose: "campaign-plan", schema: aiPlan, system: SYSTEM, prompt: buildPrompt(input, material, available), effort: "medium", timeoutMs: 150_000 });
    const creatives = validateAi(input, material, available, result.data);
    const images = creatives.filter((c) => c.kind === "image").slice(0, input.images);
    const videos = creatives.filter((c) => c.kind === "video").slice(0, input.videos);
    // Top up from the rule-based plan when the model returned too few usable ads.
    const fill = (have: PlannedCreative[], kind: "image" | "video", want: number) => {
      const usedTemplates = new Set(have.map((c) => c.spec.template));
      for (const extra of rules.creatives.filter((c) => c.kind === kind)) {
        if (have.length >= want) break;
        if (!usedTemplates.has(extra.spec.template)) have.push(extra);
      }
      return have;
    };
    return {
      source: "ai",
      audience: truncate(result.data.audience.trim(), 300) || rules.audience,
      strategy: truncate(cleanCaption(result.data.strategy, material.facts), 400) || rules.strategy,
      creatives: [...fill(images, "image", input.images), ...fill(videos, "video", input.videos)],
    };
  } catch (err) {
    if (!(err instanceof AiUnavailableError)) log.error("campaign planning failed unexpectedly", { error: err instanceof Error ? err.message : String(err) });
    return rules;
  }
}
