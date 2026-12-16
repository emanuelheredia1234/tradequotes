import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { DateTime, IANAZone } from "luxon";
import QRCode from "qrcode";
import sharp from "sharp";
import { z } from "zod";
import { isHexColor, normalizeHex } from "@/lib/color";
import { formatPhone, normalizePhone } from "@/lib/format";
import { PLATFORM_ORDER } from "@/lib/labels";
import { CREATIVE_FORMATS, type CreativeSpec, type FontPairId, type SocialPlatform } from "@/lib/types";
import {
  BADGE_REQUIREMENTS,
  FONT_PAIR_IDS,
  badgeRegionBlocker,
  LIMITS,
  REVIEW_SOURCES,
  US_STATES,
  type BrandPreviewRequest,
  type ProfileSaveResult,
  type ProfileSection,
  type SectionData,
} from "@/lib/dto/settings";
import { getDb, schema } from "../db/client";
import type { Asset, Business } from "../db/schema";
import { appUrl } from "../env";
import { badRequest, notFound } from "../http/errors";
import { quoteUrl, updateBusiness, type BusinessPatch } from "../businesses/service";
import { quoteFormConfig } from "../businesses/public";
import { getPack, isKnownTrade } from "../trades";
import { adFacts, safeLine } from "../campaigns/guard";
import { renderBrand } from "../campaigns/render";
import { listAssets, readAsset } from "../media/assets";
import { createCanvas } from "@napi-rs/canvas";
import { drawText, fitText } from "../creative/draw";
import { FONT_PAIRS, ensureFonts } from "../creative/fonts";
import { createScene, loadAssets } from "../creative/scene";
import { imageTemplate } from "../creative/templates";
import type { RenderInput } from "../creative/types";
import { createLink, ensureBioLinks, shortUrl } from "../links/service";
import { errorMessage, logger } from "../log";

const log = logger("settings");

// ───────────────────────────── text rules ─────────────────────────────

// Everything typed here ends up in emails, ads and public pages. Markup is never
// needed in any of it, so tags are refused rather than escaped and stored.
const MARKUP = /<\s*\/?\s*[a-z!?]/i;
// Bidi overrides and isolates can make stored text read differently from what was checked, and zero-width
// spaces and byte-order marks hide text. Joiners (U+200C, U+200D) and direction marks stay: emoji sequences,
// Persian and other scripts need them.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B\u202A-\u202E\u2066-\u2069\uFEFF]/g;

function clean(value: string, multiline: boolean): string {
  const stripped = value.replace(CONTROL, "");
  if (!multiline) return stripped.replace(/\s+/g, " ").trim();
  return stripped
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface TextRule {
  max: number;
  /** Message when the field is empty; omit for optional fields. */
  required?: string;
  multiline?: boolean;
}

function text(rule: TextRule) {
  return z
    .string({ error: rule.required ?? "Enter text here." })
    .transform((v) => clean(v, rule.multiline ?? false))
    .pipe(
      z
        .string()
        .max(rule.max, { error: `Use ${rule.max} characters or fewer.` })
        .refine((v) => !rule.required || v.length > 0, { error: rule.required })
        .refine((v) => !MARKUP.test(v), { error: "Use plain text, without < and > tags." }),
    );
}

/** Optional single-line text stored as null when empty. */
function optionalText(max: number) {
  return text({ max }).transform((v) => v || null);
}

function uniqueList(item: ReturnType<typeof text>, max: number, tooMany: string) {
  return z
    .array(item)
    .max(max, { error: tooMany })
    .transform((list) => {
      const seen = new Set<string>();
      return list.filter((entry) => {
        const key = entry.toLowerCase();
        if (!entry || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    });
}

const SCHEME = /^([a-z][a-z0-9+.-]*):(?!\d)/i;

/** Contractors type "acmeroofing.com"; only public http(s) addresses are accepted. */
export function normalizeWebsite(input: string): string | null {
  const scheme = SCHEME.exec(input)?.[1]?.toLowerCase();
  if (scheme && scheme !== "http" && scheme !== "https") return null;
  let url: URL;
  try {
    url = new URL(scheme ? input : `https://${input}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(url.hostname)) return null;
  url.hash = "";
  return url.toString();
}

const STATE_CODES = new Set(US_STATES.map((s) => s.code));
const SOURCE_IDS = REVIEW_SOURCES.map((s) => s.id) as [string, ...string[]];

const bool = z.boolean({ error: "Choose on or off." });

// ───────────────────────────── section schemas ─────────────────────────────

const businessSchema = z
  .strictObject({
    name: text({ max: LIMITS.name, required: "Enter your business name." }).refine((v) => v.length >= 2, { error: "Enter your business name." }),
    phone: text({ max: LIMITS.phone }).transform((v, ctx) => {
      if (!v) return null;
      if (!normalizePhone(v)) {
        ctx.issues.push({ code: "custom", message: "Enter a phone number with area code, like (614) 555-0142.", input: v });
        return z.NEVER;
      }
      return formatPhone(v);
    }),
    email: z
      .string({ error: "Enter the email customers reply to." })
      .trim()
      .toLowerCase()
      .pipe(z.email({ error: "Enter an email address like you@yourbusiness.com." }).max(LIMITS.email, { error: "That email address is too long." })),
    websiteUrl: text({ max: LIMITS.website }).transform((v, ctx) => {
      if (!v) return null;
      const url = normalizeWebsite(v);
      if (!url) {
        ctx.issues.push({ code: "custom", message: "Enter a website address like yourbusiness.com, or leave this empty.", input: v });
        return z.NEVER;
      }
      return url;
    }),
    addressLine: optionalText(LIMITS.addressLine),
    city: optionalText(LIMITS.city),
    region: z
      .string({ error: "Choose a state." })
      .trim()
      .toUpperCase()
      .refine((v) => v === "" || STATE_CODES.has(v), { error: "Choose a state from the list." })
      .transform((v) => v || null),
    postalCode: z
      .string({ error: "Enter a ZIP code." })
      .trim()
      .refine((v) => v === "" || /^\d{5}(-\d{4})?$/.test(v), { error: "Enter a 5-digit ZIP code, like 43215." })
      .transform((v) => v || null),
    timezone: z.string({ error: "Choose a time zone." }).refine((v) => v.length <= 60 && IANAZone.isValidZone(v), { error: "Choose a time zone from the list." }),
    tradeId: z.string({ error: "Choose a trade." }).refine((v) => v.length <= 60 && isKnownTrade(v), { error: "Choose a trade from the list." }),
    ownerName: text({ max: LIMITS.ownerName, required: "Enter the first name that signs your emails." }),
    yearsInBusiness: z.int({ error: "Enter a whole number of years." }).min(0, { error: "Enter 0 or more years." }).max(150, { error: "Enter 150 years or fewer." }).nullable(),
    licenseNumber: text({ max: LIMITS.licenseNumber })
      .refine((v) => /^[A-Za-z0-9#./ -]*$/.test(v), { error: "Use letters, numbers, spaces and # . / - only." })
      .transform((v) => v || null),
    licensed: bool,
    insured: bool,
    serviceAreas: uniqueList(text({ max: LIMITS.serviceArea, required: "Enter a town, city or ZIP code." }), LIMITS.serviceAreas, `List up to ${LIMITS.serviceAreas} areas.`),
    about: text({ max: LIMITS.about, multiline: true }),
    usps: uniqueList(text({ max: LIMITS.usp, required: "Enter the proof point, or remove it." }), LIMITS.usps, `List up to ${LIMITS.usps} proof points.`),
    badges: uniqueList(text({ max: LIMITS.badge, required: "Enter the badge text, or remove it." }), LIMITS.badges, `Choose up to ${LIMITS.badges} badges.`),
    freeEstimates: bool,
    emergencyService: bool,
  })
  .superRefine((value, ctx) => {
    // A badge may only state what the switches on the same page confirm.
    value.badges.forEach((badge, index) => {
      const unmet = BADGE_REQUIREMENTS.find((r) => r.pattern.test(badge) && !value[r.field])?.message ?? badgeRegionBlocker(badge, value.region);
      if (unmet) ctx.addIssue({ code: "custom", path: ["badges", index], message: unmet });
    });
    if (value.licenseNumber && !value.licensed) {
      ctx.addIssue({ code: "custom", path: ["licensed"], message: 'Turn on "Licensed" or remove the licence number.' });
    }
  });

const hex = z
  .string({ error: "Enter a colour like #1f3a4d." })
  .trim()
  .refine((v) => isHexColor(v), { error: "Enter a colour like #1f3a4d." })
  .transform((v) => normalizeHex(v));

const colorsSchema = z.strictObject({ primary: hex, accent: hex, ink: hex, paper: hex });
const fontPairSchema = z.enum(FONT_PAIR_IDS as unknown as [FontPairId, ...FontPairId[]], { error: "Choose one of the font pairs." });

const brandSchema = z.strictObject({
  colors: colorsSchema,
  fontPair: fontPairSchema,
  tagline: text({ max: LIMITS.tagline }),
  tone: text({ max: LIMITS.tone }),
});

const sourceSchema = z.enum(SOURCE_IDS, { error: "Choose where it was posted." });

const reviewsSchema = z.strictObject({
  reviews: z
    .array(
      z.strictObject({
        author: text({ max: LIMITS.reviewAuthor, required: "Enter the reviewer's name as it appears on the review." }),
        text: text({ max: LIMITS.reviewText, required: "Paste the review exactly as it was written.", multiline: true }),
        rating: z.int({ error: "Choose 1 to 5 stars." }).min(1, { error: "Choose 1 to 5 stars." }).max(5, { error: "Choose 1 to 5 stars." }),
        source: sourceSchema,
      }),
      { error: "Reviews must be a list." },
    )
    .max(LIMITS.reviews, { error: `Keep up to ${LIMITS.reviews} reviews.` }),
  rating: z
    .strictObject({
      value: z.number({ error: "Enter your average rating, like 4.8." }).min(1, { error: "Enter a rating from 1 to 5." }).max(5, { error: "Enter a rating from 1 to 5." }).transform((v) => Math.round(v * 10) / 10),
      count: z.int({ error: "Enter the number of reviews." }).min(1, { error: "Enter at least 1 review." }).max(1_000_000, { error: "That number looks too large." }),
      source: sourceSchema,
    })
    .nullable(),
});

const isoDate = z
  .string()
  .refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && DateTime.fromISO(v).isValid, { error: "Choose a valid end date." });

const offersSchema = z.strictObject({
  offers: z
    .array(
      z.strictObject({
        title: text({ max: LIMITS.offerTitle, required: "Enter the offer, like 10% off cabinet refacing." }),
        details: text({ max: LIMITS.offerDetails, multiline: true }),
        expires: z.union([z.literal("").transform(() => null), isoDate, z.null()], { error: "Choose a valid end date, or leave it empty." }),
      }),
      { error: "Offers must be a list." },
    )
    .max(LIMITS.offers, { error: `Keep up to ${LIMITS.offers} offers.` }),
});

const formSchema = z.strictObject({
  headline: text({ max: LIMITS.headline }),
  subhead: text({ max: LIMITS.subhead }),
  requirePhone: bool,
  showGallery: bool,
  showReviews: bool,
  thankYou: text({ max: LIMITS.thankYou, multiline: true }),
});

const notificationsSchema = z.strictObject({
  emails: z
    .array(z.string({ error: "Enter an email address." }).trim().toLowerCase().pipe(z.email({ error: "Enter a full email address, like office@yourbusiness.com." }).max(LIMITS.email)), {
      error: "Emails must be a list.",
    })
    .max(LIMITS.notifyEmails, { error: `Add up to ${LIMITS.notifyEmails} people.` })
    .transform((list) => [...new Set(list)]),
  newLead: bool,
  newBooking: bool,
});

const SCHEMAS = {
  business: businessSchema,
  brand: brandSchema,
  reviews: reviewsSchema,
  offers: offersSchema,
  form: formSchema,
  notifications: notificationsSchema,
} as const;

type Parsed = { [S in ProfileSection]: z.output<(typeof SCHEMAS)[S]> };

export const PROFILE_SECTIONS = Object.keys(SCHEMAS) as ProfileSection[];

/** Field messages keyed by their path inside the section's data, e.g. "reviews.2.text". */
function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

/** Validates one section's data; throws a 400 with per-field messages when it is not acceptable. */
export function parseSection<S extends ProfileSection>(section: S, raw: unknown): Parsed[S] {
  const result = SCHEMAS[section].safeParse(raw);
  if (!result.success) throw badRequest("Please check the highlighted fields.", fieldErrors(result.error));
  return result.data as Parsed[S];
}

// ───────────────────────────── read and write ─────────────────────────────

/** Every section as the settings screens show it. */
export function sectionData(business: Business): SectionData {
  const { profile, brand, settings } = business;
  return {
    business: {
      name: business.name,
      phone: business.phone ?? "",
      email: business.email ?? "",
      websiteUrl: business.websiteUrl ?? "",
      addressLine: business.addressLine ?? "",
      city: business.city ?? "",
      region: business.region ?? "",
      postalCode: business.postalCode ?? "",
      timezone: business.timezone,
      tradeId: business.tradeId,
      ownerName: profile.ownerName,
      yearsInBusiness: profile.yearsInBusiness,
      licenseNumber: profile.licenseNumber ?? "",
      licensed: profile.licensed,
      insured: profile.insured,
      serviceAreas: profile.serviceAreas,
      about: profile.about,
      usps: profile.usps,
      badges: profile.badges,
      freeEstimates: profile.freeEstimates,
      emergencyService: profile.emergencyService,
    },
    brand: { colors: { ...brand.colors }, fontPair: brand.fontPair, tagline: brand.tagline, tone: brand.tone },
    reviews: { reviews: profile.reviews, rating: profile.rating },
    offers: { offers: profile.offers },
    form: {
      headline: settings.form.headline,
      subhead: settings.form.subhead,
      requirePhone: settings.form.requirePhone,
      showGallery: settings.form.showGallery,
      showReviews: settings.form.showReviews,
      thankYou: settings.form.thankYou,
    },
    notifications: { emails: settings.notifications.emails, newLead: settings.notifications.newLead, newBooking: settings.notifications.newBooking },
  };
}

/** The columns one section changes, merged into the row as it is now. */
function patchFor<S extends ProfileSection>(section: S, current: Business, data: Parsed[S]): BusinessPatch {
  switch (section) {
    case "business": {
      const d = data as Parsed["business"];
      return {
        name: d.name,
        phone: d.phone,
        email: d.email,
        websiteUrl: d.websiteUrl,
        addressLine: d.addressLine,
        city: d.city,
        region: d.region,
        postalCode: d.postalCode,
        timezone: d.timezone,
        tradeId: d.tradeId,
        profile: {
          ...current.profile,
          ownerName: d.ownerName,
          yearsInBusiness: d.yearsInBusiness,
          licenseNumber: d.licenseNumber,
          licensed: d.licensed,
          insured: d.insured,
          serviceAreas: d.serviceAreas,
          about: d.about,
          usps: d.usps,
          badges: d.badges,
          freeEstimates: d.freeEstimates,
          emergencyService: d.emergencyService,
        },
      };
    }
    case "brand": {
      const d = data as Parsed["brand"];
      const completed = current.onboarding.completed.includes("brand") ? current.onboarding.completed : [...current.onboarding.completed, "brand" as const];
      return { brand: { ...current.brand, ...d }, onboarding: { ...current.onboarding, completed } };
    }
    case "reviews": {
      const d = data as Parsed["reviews"];
      return { profile: { ...current.profile, reviews: d.reviews, rating: d.rating } };
    }
    case "offers": {
      const d = data as Parsed["offers"];
      return { profile: { ...current.profile, offers: d.offers } };
    }
    case "form": {
      const d = data as Parsed["form"];
      return { settings: { ...current.settings, form: { ...current.settings.form, ...d } } };
    }
    case "notifications": {
      const d = data as Parsed["notifications"];
      return { settings: { ...current.settings, notifications: d } };
    }
  }
  throw new Error(`Unknown settings section ${String(section)}`);
}

/**
 * Saves one section. The row is read and locked inside the transaction, so two
 * sections saved at the same moment (two tabs, two people) each merge into the
 * other's result instead of writing back a stale copy of the JSON columns.
 */
export async function saveProfileSection<S extends ProfileSection>(businessId: string, section: S, raw: unknown): Promise<ProfileSaveResult<S>> {
  const data = parseSection(section, raw);
  const db = await getDb();
  const saved = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(schema.businesses).where(eq(schema.businesses.id, businessId)).for("update");
    if (!current) throw notFound();
    return updateBusiness(businessId, patchFor(section, current, data), tx);
  });
  return { section, data: sectionData(saved)[section] };
}

// ───────────────────────────── quote form and sharing ─────────────────────────────

/** What the quote form says when the contractor leaves the headline and sub-headline empty. */
export async function formPlaceholders(business: Business): Promise<{ headline: string; subhead: string }> {
  const blank = { ...business, settings: { ...business.settings, form: { ...business.settings.form, headline: "", subhead: "" } } };
  const config = await quoteFormConfig(blank);
  return { headline: config.headline, subhead: config.subhead };
}

const escapeAttr = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * HTML the contractor pastes into their own website: the quote form in an
 * iframe that grows to fit its content. The script only accepts height
 * messages from this site and from that one iframe.
 */
export function embedSnippet(business: Pick<Business, "slug" | "name">): string {
  const origin = new URL(appUrl()).origin;
  const src = `${quoteUrl(business)}?embed=1`;
  const id = `tradequotes-${business.slug}`;
  return [
    `<iframe id="${id}" src="${escapeAttr(src)}" title="${escapeAttr(`Request an estimate from ${business.name}`)}" loading="lazy" style="display:block;width:100%;max-width:720px;height:900px;margin:0 auto;border:0"></iframe>`,
    "<script>",
    "(function () {",
    `  var frame = document.getElementById(${JSON.stringify(id)});`,
    "  window.addEventListener(\"message\", function (event) {",
    `    if (event.origin !== ${JSON.stringify(origin)} || event.source !== frame.contentWindow) return;`,
    "    var data = event.data;",
    "    if (data && data.type === \"tradequotes:height\" && typeof data.height === \"number\" && data.height > 0) {",
    "      frame.style.height = Math.ceil(data.height) + \"px\";",
    "    }",
    "  });",
    "})();",
    "</script>",
  ].join("\n");
}

export interface BioLink {
  platform: SocialPlatform;
  url: string;
  /** The business has this platform connected for publishing. */
  connected: boolean;
}

/**
 * The permanent profile link of every platform, connected accounts first. Null
 * when the links could not be made; the rest of the page still works then.
 */
export async function bioLinks(business: Business): Promise<BioLink[] | null> {
  try {
    const urls = await ensureBioLinks(business);
    const connected = new Set(business.social.accounts.map((a) => a.platform));
    return [...PLATFORM_ORDER]
      .sort((a, b) => Number(connected.has(b)) - Number(connected.has(a)))
      .filter((platform) => typeof urls[platform] === "string")
      .map((platform) => ({ platform, url: urls[platform], connected: connected.has(platform) }));
  } catch (err) {
    log.warn("profile links unavailable", { businessId: business.id, error: errorMessage(err) });
    return null;
  }
}

/** Label of the permanent link printed QR codes point at. */
export const QR_LABEL = "qr";

/**
 * Where a printed QR code sends people: one permanent tracked link, so
 * requests from flyers and yard signs are counted as such. Falls back to the
 * plain quote address when no link can be made.
 */
export async function qrTargetUrl(business: Pick<Business, "id" | "slug">): Promise<string> {
  try {
    const db = await getDb();
    const code = await db.transaction(async (tx) => {
      // Two first downloads at once must not each create a link: the printed code would then depend on timing.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"qr-link:" + business.id}))`);
      const [existing] = await tx
        .select({ code: schema.links.code })
        .from(schema.links)
        .where(and(eq(schema.links.businessId, business.id), isNull(schema.links.postId), eq(schema.links.platform, "qr"), eq(schema.links.label, QR_LABEL)))
        .orderBy(asc(schema.links.createdAt), asc(schema.links.code))
        .limit(1);
      if (existing) return existing.code;
      return (await createLink({ businessId: business.id, platform: "qr", label: QR_LABEL }, tx)).code;
    });
    return shortUrl(code);
  } catch (err) {
    log.warn("tracked QR link unavailable, using the quote address", { businessId: business.id, error: errorMessage(err) });
    return quoteUrl(business);
  }
}

export type QrFormat = "png" | "svg";

/** QR code sized for print: 1200 px PNG (10 cm at 300 dpi) or resolution-free SVG, with the quiet zone scanners need. */
export async function renderQr(url: string, format: QrFormat): Promise<Buffer | string> {
  const options = { errorCorrectionLevel: "Q" as const, margin: 4, color: { dark: "#000000ff", light: "#ffffffff" } };
  if (format === "svg") return QRCode.toString(url, { ...options, type: "svg" });
  return QRCode.toBuffer(url, { ...options, type: "png", width: 1200 });
}

// ───────────────────────────── brand preview ─────────────────────────────

export const PREVIEW_MAX_WIDTH = 1080;
export const PREVIEW_MIN_WIDTH = 320;

export const brandPreviewSchema = z.strictObject({
  colors: colorsSchema,
  fontPair: fontPairSchema,
  tagline: text({ max: LIMITS.tagline }),
  width: z.int().min(PREVIEW_MIN_WIDTH).max(4000).optional(),
});

export type BrandPreviewInput = z.output<typeof brandPreviewSchema>;

// Keeps a burst of previews from several contractors from starving the ad renderer and the web server of CPU.
const MAX_CONCURRENT_PREVIEWS = 2;
let running = 0;
const waiting: (() => void)[] = [];

async function withPreviewSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_PREVIEWS) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

// The same photo is used for every preview of a business, and reading and decoding the full-size original is
// the slowest step. A copy already reduced to the largest preview size is kept instead (a few hundred KB each).
const photoCache = new Map<string, Buffer>();
const PHOTO_CACHE_SIZE = 16;

async function cachedPhoto(asset: Asset): Promise<Buffer | null> {
  const hit = photoCache.get(asset.id);
  if (hit) return hit;
  const original = await readAsset(asset);
  if (!original) return null;
  const { height } = CREATIVE_FORMATS.portrait;
  const reduced = await sharp(original).rotate().resize({ width: height, height, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
  photoCache.set(asset.id, reduced);
  if (photoCache.size > PHOTO_CACHE_SIZE) photoCache.delete(photoCache.keys().next().value as string);
  return reduced;
}

/** The finished-work photo a preview is shown on: the best rated one that is not a "before" shot. */
async function previewPhoto(business: Business): Promise<{ id: string; data: Buffer; focus?: { x: number; y: number } } | null> {
  const photos = await listAssets(business.id, "work_photo", { limit: 24 });
  const best = photos
    .filter((p) => p.analysis?.stage !== "before")
    .sort((a, b) => (b.analysis?.quality ?? 3) - (a.analysis?.quality ?? 3))[0];
  if (!best) return null;
  const data = await cachedPhoto(best);
  return data ? { id: best.id, data, focus: best.analysis?.focus } : null;
}

/** Copy for the preview ad: the trade's own ad lines, only those this business may truthfully use. */
function previewSpec(business: Business, photoId: string | null): CreativeSpec {
  const facts = adFacts(business);
  const pack = getPack(business.tradeId);
  const usable = pack.adAngles.filter((a) => safeLine(a.headline, facts, "") !== "" && safeLine(a.subhead, facts, "x") !== "x" && safeLine(a.cta, facts, "") !== "");
  const angle = usable.find((a) => a.kind === "proof") ?? usable.find((a) => a.kind !== "offer") ?? {
    kind: "proof" as const,
    headline: "See your price range online",
    subhead: "Answer a few quick questions about your project.",
    cta: "Get My Estimate",
  };
  return {
    template: "hero",
    angle: angle.kind,
    photoIds: photoId ? [photoId] : [],
    headline: angle.headline,
    subhead: angle.subhead,
    cta: angle.cta,
    badge: facts.freeEstimates ? "Free estimates" : "",
    bullets: [],
    review: null,
    photoCaptions: [],
    music: "none",
    seed: 7,
  };
}

/**
 * A real ad (hero template, feed portrait) in the brand being edited, as PNG.
 * Rendered by the same engine as the ads, at a reduced scale so a live preview
 * stays quick. Null when the request was abandoned before rendering started.
 */
export async function renderBrandPreview(
  business: Business,
  input: BrandPreviewInput | BrandPreviewRequest,
  signal?: AbortSignal,
): Promise<{ png: Buffer; withPhoto: boolean } | null> {
  const width = Math.min(PREVIEW_MAX_WIDTH, Math.max(PREVIEW_MIN_WIDTH, Math.round(input.width ?? 720)));
  const draft: Business = { ...business, brand: { ...business.brand, colors: input.colors, fontPair: input.fontPair, tagline: input.tagline } };
  return withPreviewSlot(async () => {
    // While this request waited for a slot the browser may have moved on to newer values.
    if (signal?.aborted) return null;
    const photo = await previewPhoto(business);
    const renderInput: RenderInput = { spec: previewSpec(business, photo?.id ?? null), brand: await renderBrand(draft), photos: photo ? [photo] : [] };
    const template = imageTemplate("hero");
    const base = CREATIVE_FORMATS.portrait;
    const scale = width / base.width;
    const assets = await loadAssets(renderInput, { width: Math.round(base.width * scale), height: Math.round(base.height * scale) }, { photoCount: template.photoCount, blur: template.needsBlur, qr: template.needsQr });
    const { canvas, scene } = createScene(renderInput, "portrait", assets, scale);
    template.draw(scene);
    return { png: await canvas.encode("png"), withPhoto: assets.photos.length > 0 };
  });
}

// ───────────────────────────── font samples ─────────────────────────────

const SAMPLE_WIDTH = 560;
const SAMPLE_HEIGHT = 124;

/**
 * A small picture of each font pair (the business name in the headline face,
 * one line in the body face), drawn by the ad engine itself so the sample is
 * exactly what the ads will use. Data URLs, two pixels per CSS pixel.
 */
export function fontSamples(name: string, line: string, ink = "#0c1524"): Record<FontPairId, string> {
  ensureFonts();
  const out = {} as Record<FontPairId, string>;
  for (const id of FONT_PAIR_IDS) {
    const pair = FONT_PAIRS[id];
    const canvas = createCanvas(SAMPLE_WIDTH, SAMPLE_HEIGHT);
    const ctx = canvas.getContext("2d");
    const pad = 4;
    const display = pair.display.upper ? name.toUpperCase() : name;
    const head = fitText(ctx, display, { font: pair.display, maxWidth: SAMPLE_WIDTH - pad * 2, maxHeight: 72, maxLines: 1, maxSize: 60 * pair.display.scale, minSize: 30 });
    drawText(ctx, head, pad, 14, { color: ink });
    const bodyText = pair.body.upper ? line.toUpperCase() : line;
    const body = fitText(ctx, bodyText, { font: pair.body, maxWidth: SAMPLE_WIDTH - pad * 2, maxHeight: 40, maxLines: 1, maxSize: 30 * pair.body.scale, minSize: 18 });
    drawText(ctx, body, pad, 14 + head.height + 22, { color: ink, alpha: 0.72 });
    out[id] = `data:image/png;base64,${canvas.toBuffer("image/png").toString("base64")}`;
  }
  return out;
}
