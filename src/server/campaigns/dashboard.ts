import "server-only";
import { and, count, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { z } from "zod";
import {
  AD_FORMAT_NAMES,
  AD_FORMAT_ORDER,
  AD_FORMAT_USE,
  AD_TEXT_LIMITS,
  CAMPAIGN_LIMITS,
  MIN_SCHEDULE_LEAD_MINUTES,
  type AdCard,
  type AdDetail,
  type AdKind,
  type AdPlatformResult,
  type AdPostRow,
  type AdPostSummary,
  type AdPostsPage,
  type AdResultsPage,
  type AdText,
  type AdsOverview,
  type ArchivedAds,
  type CalendarDay,
  type CampaignCard,
  type CampaignStatus,
  type PlatformPreview,
  type PublishOptions,
  type PublishPlatform,
  type SocialSettingsView,
  type SocialTargetView,
} from "@/lib/dto/ads";
import { formatClock, formatDate, formatDay, timeAgo, truncate } from "@/lib/format";
import { PLATFORMS } from "@/lib/labels";
import { CREATIVE_FORMATS, type CreativeFormat, type CreativeSpec, type ImageTemplateId, type PlatformResult, type SocialPlatform, type VideoTemplateId } from "@/lib/types";
import { byPost, lastDaysRange } from "../analytics/queries";
import { activeServices } from "../businesses/service";
import { hasFfmpeg } from "../creative/ffmpeg";
import { getDb, schema } from "../db/client";
import type { Asset, Business, Campaign, Creative, Post } from "../db/schema";
import { HttpError, badRequest, conflict, notFound } from "../http/errors";
import { ensureBioLinks, shortUrl } from "../links/service";
import { assetPath } from "../media/assets";
import { listTargets, publishablePlatforms } from "../social/accounts";
import { composeTexts, type PlatformText } from "../social/captions";
import { socialClient } from "../social/client";
import { listPosts, type PostView } from "../social/publish";
import { isUploadPostError } from "../social/errors";
import { socialOverview } from "../social/view";
import { createCampaign } from "./generate";
import { adFacts, cleanHashtags, hasUnsupportedClaim, type AdFacts } from "./guard";
import { ensureVariant, requestRender } from "./render";

/**
 * What the ads screens show: the gallery of campaigns and their ads, one ad
 * with its formats and words, what publishing it would send, the post
 * calendar and the results per post. Every query is scoped to one business.
 */

const STYLE_NAMES: Record<ImageTemplateId | VideoTemplateId, string> = {
  hero: "Photo with headline",
  split: "Photo and panel",
  before_after: "Before and after",
  review: "Customer review",
  collage: "Recent jobs",
  offer: "Your offer",
  checklist: "Checklist",
  instant_quote: "Instant estimate",
  service_area: "Where you work",
  trust: "Why choose you",
  showcase: "Job reel",
  before_after_reveal: "Before and after reveal",
  offer_promo: "Offer video",
  review_spotlight: "Review video",
  tips: "Tips video",
};

const CAMPAIGNS_SHOWN = 12;
const SETTINGS_SOCIAL = "/app/settings/social";

function styleName(template: CreativeSpec["template"]): string {
  return STYLE_NAMES[template] ?? "Ad";
}

/** Generated titles end in "| Business name" for the platforms; inside the business's own dashboard that is noise. */
function shortTitle(title: string, businessName: string): string {
  const suffix = ` | ${businessName}`;
  return title.endsWith(suffix) ? title.slice(0, -suffix.length).trim() || title : title;
}

const plain = (headline: string) => headline.replace(/\*/g, "").replace(/\s+/g, " ").trim();

// ───────────────────────────── shared loading ─────────────────────────────

interface CardContext {
  assets: Map<string, Asset>;
  /** Render progress of ads whose job is running, 0-100. */
  progress: Map<string, number>;
  posts: Map<string, { posted: number; scheduled: number }>;
}

async function assetsById(businessId: string, ids: (string | null | undefined)[]): Promise<Map<string, Asset>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!wanted.length) return new Map();
  const db = await getDb();
  const rows = await db
    .select()
    .from(schema.assets)
    .where(and(eq(schema.assets.businessId, businessId), inArray(schema.assets.id, wanted)));
  return new Map(rows.map((a) => [a.id, a]));
}

/** Progress reported by running jobs, keyed by the id the payload names (`creativeId` or `campaignId`). */
async function runningProgress(businessId: string, type: "creative.render" | "campaign.generate", key: "creativeId" | "campaignId", ids: string[]): Promise<Map<string, { pct: number; note: string | null }>> {
  if (!ids.length) return new Map();
  const db = await getDb();
  const target = sql<string>`${schema.jobs.payload} ->> ${key}`;
  const rows = await db
    .select({ id: target, progress: schema.jobs.progress })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, businessId), eq(schema.jobs.type, type), eq(schema.jobs.status, "running"), inArray(target, ids)));
  return new Map(rows.filter((r) => r.progress).map((r) => [r.id, { pct: Math.max(0, Math.min(100, r.progress?.pct ?? 0)), note: r.progress?.note ?? null }]));
}

async function postCounts(businessId: string, creativeIds: string[]): Promise<Map<string, { posted: number; scheduled: number }>> {
  const out = new Map<string, { posted: number; scheduled: number }>();
  if (!creativeIds.length) return out;
  const db = await getDb();
  const rows = await db
    .select({ creativeId: schema.posts.creativeId, status: schema.posts.status, n: count() })
    .from(schema.posts)
    // Simulated posts never reached a social network, so they do not count as posted.
    .where(and(eq(schema.posts.businessId, businessId), inArray(schema.posts.creativeId, creativeIds), eq(schema.posts.simulated, false)))
    .groupBy(schema.posts.creativeId, schema.posts.status);
  for (const row of rows) {
    const entry = out.get(row.creativeId) ?? { posted: 0, scheduled: 0 };
    if (row.status === "published" || row.status === "partial" || row.status === "publishing") entry.posted += row.n;
    if (row.status === "scheduled") entry.scheduled += row.n;
    out.set(row.creativeId, entry);
  }
  return out;
}

async function cardContext(businessId: string, creatives: Creative[]): Promise<CardContext> {
  const busy = creatives.filter((c) => c.status === "rendering").map((c) => c.id);
  const [assets, progress, posts] = await Promise.all([
    assetsById(
      businessId,
      creatives.flatMap((c) => [c.assetId, c.thumbAssetId]),
    ),
    runningProgress(businessId, "creative.render", "creativeId", busy),
    postCounts(
      businessId,
      creatives.map((c) => c.id),
    ),
  ]);
  return { assets, progress: new Map([...progress].map(([id, p]) => [id, p.pct])), posts };
}

function toCard(creative: Creative, ctx: CardContext): AdCard {
  const media = creative.assetId ? ctx.assets.get(creative.assetId) : undefined;
  const thumb = creative.thumbAssetId ? ctx.assets.get(creative.thumbAssetId) : undefined;
  const counts = ctx.posts.get(creative.id) ?? { posted: 0, scheduled: 0 };
  const working = creative.status === "queued" || creative.status === "rendering";
  return {
    id: creative.id,
    campaignId: creative.campaignId,
    kind: creative.kind,
    status: creative.status,
    style: styleName(creative.spec.template),
    headline: plain(creative.spec.headline),
    thumbUrl: thumb ? assetPath(thumb) : null,
    mediaUrl: media ? assetPath(media) : null,
    progress: creative.status === "rendering" ? (ctx.progress.get(creative.id) ?? null) : null,
    // A first render has nothing to show yet; a re-render keeps showing the previous picture.
    updating: working && creative.renderedRevision > 0,
    error: creative.status === "failed" ? "This ad could not be made. Try again, or archive it." : null,
    approved: Boolean(creative.approvedAt),
    archived: Boolean(creative.archivedAt),
    posted: counts.posted,
    scheduled: counts.scheduled,
  };
}

async function ownedCreative(business: Pick<Business, "id">, creativeId: string): Promise<Creative> {
  const db = await getDb();
  const [creative] = await db
    .select()
    .from(schema.creatives)
    .where(and(eq(schema.creatives.id, creativeId), eq(schema.creatives.businessId, business.id)));
  if (!creative) throw notFound("That ad was not found.");
  return creative;
}

// ───────────────────────────── campaigns ─────────────────────────────

/** The campaign's state as the contractor sees it, from the ads still in view (archived ones no longer hold it up). */
function campaignCard(campaign: Campaign, ads: AdCard[], business: Pick<Business, "timezone">, planning: { pct: number; note: string | null } | undefined): CampaignCard {
  const total = ads.length;
  const ready = ads.filter((a) => a.status === "ready").length;
  const failed = ads.filter((a) => a.status === "failed").length;
  const working = ads.filter((a) => a.status === "queued" || a.status === "rendering");
  let status: CampaignStatus = campaign.status;
  if (campaign.status === "rendering" || campaign.status === "ready") status = working.length ? "rendering" : "ready";

  let pct = 100;
  let step: string | null = null;
  if (status === "planning") {
    // Planning is the first fifth of the work; the job reports its own steps.
    pct = Math.round(((planning?.pct ?? 0) / 100) * 20);
    step = planning?.note ?? "Getting started";
  } else if (status === "rendering") {
    const partial = working.reduce((sum, a) => sum + (a.progress ?? 0) / 100, 0);
    pct = Math.round(20 + (80 * (ready + failed + partial)) / Math.max(1, total));
    const imagesLeft = working.some((a) => a.kind === "image");
    step = imagesLeft ? `Making ad ${Math.min(total, ready + failed + 1)} of ${total}` : "Making the videos. They take a minute or two each.";
  }
  const skipped = campaign.error && status !== "failed" ? "Videos were left out: this server cannot make videos right now." : null;
  return {
    id: campaign.id,
    name: campaign.name,
    status,
    createdLabel: formatDate(campaign.createdAt, business.timezone),
    strategy: campaign.brief?.strategy ?? null,
    note: status === "failed" ? (campaign.error ?? "These ads could not be planned. Try again.") : skipped,
    progress: { total, ready, failed, pct, step },
    ads,
  };
}

async function campaignCards(business: Business, campaigns: Campaign[]): Promise<CampaignCard[]> {
  if (!campaigns.length) return [];
  const db = await getDb();
  const ids = campaigns.map((c) => c.id);
  const creatives = await db
    .select()
    .from(schema.creatives)
    .where(and(eq(schema.creatives.businessId, business.id), inArray(schema.creatives.campaignId, ids), isNull(schema.creatives.archivedAt)))
    .orderBy(schema.creatives.createdAt, schema.creatives.id);
  const [ctx, planning] = await Promise.all([
    cardContext(business.id, creatives),
    runningProgress(
      business.id,
      "campaign.generate",
      "campaignId",
      campaigns.filter((c) => c.status === "planning").map((c) => c.id),
    ),
  ]);
  // Stills first within a campaign, in plan order: they are ready first and are what most posts use.
  const ordered = [...creatives].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "image" ? -1 : 1));
  return campaigns.map((campaign) =>
    campaignCard(
      campaign,
      ordered.filter((c) => c.campaignId === campaign.id).map((c) => toCard(c, ctx)),
      business,
      planning.get(campaign.id),
    ),
  );
}

export async function adsOverview(business: Business): Promise<AdsOverview> {
  const db = await getDb();
  const [campaigns, [archived], [photos], services] = await Promise.all([
    db.select().from(schema.campaigns).where(eq(schema.campaigns.businessId, business.id)).orderBy(desc(schema.campaigns.createdAt), desc(schema.campaigns.id)).limit(CAMPAIGNS_SHOWN),
    db
      .select({ n: count() })
      .from(schema.creatives)
      .where(and(eq(schema.creatives.businessId, business.id), isNotNull(schema.creatives.archivedAt))),
    db
      .select({ n: count() })
      .from(schema.assets)
      .where(and(eq(schema.assets.businessId, business.id), eq(schema.assets.kind, "work_photo"), isNull(schema.assets.archivedAt))),
    activeServices(business.id),
  ]);
  const cards = await campaignCards(business, campaigns);
  return {
    campaigns: cards,
    archivedCount: archived?.n ?? 0,
    busy: cards.some((c) => c.status === "planning" || c.status === "rendering"),
    services: services.map((s) => ({ id: s.id, name: s.name })),
    photoCount: photos?.n ?? 0,
    videoAvailable: hasFfmpeg(),
  };
}

export async function archivedAds(business: Business): Promise<ArchivedAds> {
  const db = await getDb();
  const creatives = await db
    .select()
    .from(schema.creatives)
    .where(and(eq(schema.creatives.businessId, business.id), isNotNull(schema.creatives.archivedAt)))
    .orderBy(desc(schema.creatives.archivedAt), desc(schema.creatives.id))
    .limit(100);
  const ctx = await cardContext(business.id, creatives);
  return { ads: creatives.map((c) => toCard(c, ctx)) };
}

/** One campaign, for the page that follows its progress. */
export async function campaignView(business: Business, campaignId: string): Promise<CampaignCard> {
  const db = await getDb();
  const [campaign] = await db
    .select()
    .from(schema.campaigns)
    .where(and(eq(schema.campaigns.id, campaignId), eq(schema.campaigns.businessId, business.id)));
  if (!campaign) throw notFound("Those ads were not found.");
  const [card] = await campaignCards(business, [campaign]);
  return card;
}

export const newCampaignSchema = z.strictObject({
  images: z
    .number({ error: "Choose how many image ads to make." })
    .int()
    .min(CAMPAIGN_LIMITS.images.min, { error: `Make at least ${CAMPAIGN_LIMITS.images.min} image ad.` })
    .max(CAMPAIGN_LIMITS.images.max, { error: `Make at most ${CAMPAIGN_LIMITS.images.max} image ads at a time.` }),
  videos: z
    .number({ error: "Choose how many video ads to make." })
    .int()
    .min(CAMPAIGN_LIMITS.videos.min)
    .max(CAMPAIGN_LIMITS.videos.max, { error: `Make at most ${CAMPAIGN_LIMITS.videos.max} video ads at a time.` }),
  serviceId: z.string().trim().min(1).max(64).nullish(),
});

export type NewCampaign = z.infer<typeof newCampaignSchema>;

/** Starts a set of ads. One set at a time: rendering is the heaviest work this server does. */
export async function startCampaign(business: Business, input: NewCampaign): Promise<CampaignCard> {
  const db = await getDb();
  const [busy] = await db
    .select({ id: schema.campaigns.id })
    .from(schema.campaigns)
    .where(and(eq(schema.campaigns.businessId, business.id), inArray(schema.campaigns.status, ["planning", "rendering"])))
    .limit(1);
  if (busy) {
    const current = await campaignView(business, busy.id);
    if (current.status === "planning" || current.status === "rendering") throw conflict("Your last set of ads is still being made. Start another once it is finished.");
  }
  let name: string | undefined;
  if (input.serviceId) {
    const service = (await activeServices(business.id)).find((s) => s.id === input.serviceId);
    if (!service) throw badRequest("Choose one of your services.", { serviceId: "Choose one of your services." });
    name = `${service.name} ads`;
  }
  const videos = hasFfmpeg() ? input.videos : 0;
  const campaign = await createCampaign(business, { images: input.images, videos, name, serviceId: input.serviceId ?? null });
  return campaignView(business, campaign.id);
}

// ───────────────────────────── one ad ─────────────────────────────

function textOf(creative: Creative): AdText {
  return {
    headline: creative.spec.headline,
    subhead: creative.spec.subhead,
    cta: creative.spec.cta,
    badge: creative.spec.badge,
    caption: creative.copy.caption,
    hashtags: creative.copy.hashtags,
  };
}

function platformResult(result: PlatformResult, simulated: boolean): AdPlatformResult {
  return {
    platform: result.platform,
    label: PLATFORMS[result.platform]?.label ?? result.platform,
    status: result.status,
    url: simulated ? null : (result.url ?? null),
    error: result.error ?? null,
  };
}

function whenOf(post: Pick<Post, "status" | "scheduledAt" | "publishedAt" | "createdAt">): Date {
  if (post.status === "published" || post.status === "partial") return post.publishedAt ?? post.scheduledAt ?? post.createdAt;
  return post.scheduledAt ?? post.createdAt;
}

/** "Thu, Dec 17 · 6 pm"; a post in another year (scheduled for next spring, or last year's) also names the year. */
function whenLabel(date: Date, timezone: string, now = new Date()): string {
  const year = DateTime.fromJSDate(date, { zone: timezone }).year !== DateTime.fromJSDate(now, { zone: timezone }).year;
  return `${formatDay(date, timezone, { year })} · ${formatClock(date, timezone)}`;
}

/** Same rules as the social module's post view: cancel while waiting, retry when a platform failed. */
function summary(post: Pick<Post, "id" | "status" | "scheduledAt" | "publishedAt" | "createdAt" | "simulated" | "results" | "error">, timezone: string): AdPostSummary {
  return {
    id: post.id,
    status: post.status,
    whenLabel: whenLabel(whenOf(post), timezone),
    simulated: post.simulated,
    results: post.results.map((r) => platformResult(r, post.simulated)),
    error: post.error,
    canCancel: post.status === "scheduled",
    canRetry: (post.status === "failed" || post.status === "partial") && post.results.some((r) => r.status === "failed"),
  };
}

export async function adDetail(business: Business, creativeId: string): Promise<AdDetail> {
  const creative = await ownedCreative(business, creativeId);
  const db = await getDb();
  const [ctx, campaign, posts] = await Promise.all([
    cardContext(business.id, [creative]),
    creative.campaignId
      ? db
          .select({ name: schema.campaigns.name })
          .from(schema.campaigns)
          .where(and(eq(schema.campaigns.id, creative.campaignId), eq(schema.campaigns.businessId, business.id)))
      : Promise.resolve([]),
    db
      .select()
      .from(schema.posts)
      .where(and(eq(schema.posts.businessId, business.id), eq(schema.posts.creativeId, creative.id)))
      .orderBy(desc(sql`coalesce(${schema.posts.scheduledAt}, ${schema.posts.createdAt})`))
      .limit(20),
  ]);
  const variants = await assetsById(business.id, Object.values(creative.variants));
  const card = toCard(creative, ctx);
  const media = creative.assetId ? ctx.assets.get(creative.assetId) : undefined;
  const ready = creative.status === "ready";
  const formats =
    creative.kind === "image"
      ? AD_FORMAT_ORDER.map((format) => {
          const id = creative.variants[format];
          const asset = id ? variants.get(id) : undefined;
          return {
            format,
            name: AD_FORMAT_NAMES[format],
            use: AD_FORMAT_USE[format],
            width: CREATIVE_FORMATS[format].width,
            height: CREATIVE_FORMATS[format].height,
            // Renditions of an older version are about to be replaced; showing them would show the old words.
            url: asset && (ready || card.updating) ? assetPath(asset) : null,
          };
        })
      : [];
  return {
    ...card,
    revision: creative.revision,
    campaignName: campaign[0]?.name ?? null,
    text: textOf(creative),
    formats,
    posterUrl: creative.kind === "video" ? card.thumbUrl : null,
    // Whole seconds rounded down, as video players count them.
    durationSeconds: media?.durationMs ? Math.max(1, Math.floor(media.durationMs / 1000)) : null,
    posts: posts.map((p) => summary(p, business.timezone)),
    live: !socialClient().simulated,
  };
}

// ───────────────────────────── editing the words ─────────────────────────────

/**
 * Compatibility forms (full-width letters, ligatures) are folded and invisible
 * characters removed before anything is checked: "ｆｒｅｅ" or "fr\u200bee" must
 * not slip past the claims filter, and would not draw on the picture anyway.
 */
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
const normalise = (v: string) => v.normalize("NFKC").replace(INVISIBLE, "");

/** The ad fonts have no emoji: they would silently disappear from the picture. */
const EMOJI = /\p{Extended_Pictographic}/u;
/** Longer words do not fit across the headline at feed size and run off the picture. */
const MAX_HEADLINE_WORD = 20;

const line = (max: number, label: string) =>
  z
    .string({ error: `Enter the ${label}.` })
    .transform((v) => normalise(v).replace(/\s+/g, " ").trim())
    .pipe(
      z
        .string()
        .max(max, { error: `Keep the ${label} to ${max} characters or fewer.` })
        .refine((v) => !EMOJI.test(v), { error: "Emoji cannot be drawn on the picture. Use them in the post text instead." }),
    );

export const adTextSchema = z
  .strictObject({
    headline: line(AD_TEXT_LIMITS.headline, "headline")
      .refine((v) => plain(v).length > 0, { error: "The ad needs a headline." })
      .refine((v) => plain(v).split(" ").every((word) => word.length <= MAX_HEADLINE_WORD), {
        error: `Words in the headline can be at most ${MAX_HEADLINE_WORD} letters long, or they run off the picture.`,
      }),
    subhead: line(AD_TEXT_LIMITS.subhead, "sub-headline"),
    cta: line(AD_TEXT_LIMITS.cta, "button text").pipe(z.string().min(1, { error: "The ad needs button text." })),
    badge: line(AD_TEXT_LIMITS.badge, "label"),
    caption: z
      .string({ error: "Enter the post text." })
      .transform((v) => normalise(v.replace(/\r\n?/g, "\n")).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim())
      .pipe(z.string().min(1, { error: "The post needs some text." }).max(AD_TEXT_LIMITS.caption, { error: `Keep the post text to ${AD_TEXT_LIMITS.caption} characters or fewer.` })),
    hashtags: z
      .array(
        z
          .string()
          .trim()
          .regex(/^#?[A-Za-z0-9_]{2,39}$/, { error: "Hashtags use letters, numbers and underscores only, with no spaces." }),
      )
      .max(AD_TEXT_LIMITS.hashtags, { error: `Use ${AD_TEXT_LIMITS.hashtags} hashtags or fewer.` }),
  })
  .partial();

export type AdTextPatch = z.infer<typeof adTextSchema>;

const FIELD_NAMES: Record<keyof AdText, string> = {
  headline: "headline",
  subhead: "sub-headline",
  cta: "button text",
  badge: "label",
  caption: "post text",
  hashtags: "hashtags",
};

/**
 * Why a text is refused, worked out from the guard itself: the claim is
 * re-checked with one confirmation added at a time, and the first one that
 * makes it acceptable names what is missing. Claims no confirmation allows
 * (prices, "best", customer counts) get the general rule.
 */
export function explainClaim(text: string, facts: AdFacts): string {
  const fixes: { change: Partial<AdFacts>; message: string }[] = [
    { change: { freeEstimates: true }, message: "Your profile does not say estimates are free. Remove “free”, or turn on free estimates in Settings, Business." },
    { change: { licensed: true }, message: "Your profile does not say you are licensed. Remove it, or confirm it in Settings, Business." },
    { change: { insured: true }, message: "Your profile does not say you are insured. Remove it, or confirm it in Settings, Business." },
    { change: { emergencyService: true }, message: "Response-time promises such as same-day or 24/7 need emergency service confirmed in Settings, Business." },
    { change: { hasOffer: true }, message: "Discounts, financing and deadlines can only appear while you have a current offer. Add one in Settings, Reviews and offers." },
    { change: { yearsInBusiness: 1 }, message: "Your profile does not say how long you have been in business. Remove it, or add it in Settings, Business." },
    { change: { badges: [...facts.badges, "guarantee"] }, message: "Guarantees and warranties can only appear when you list one as a badge in Settings, Business." },
    { change: { badges: [...facts.badges, "bonded"] }, message: "“Bonded” can only appear when you list it as a badge in Settings, Business." },
  ];
  for (const fix of fixes) if (!hasUnsupportedClaim(text, { ...facts, ...fix.change })) return fix.message;
  return "Ads cannot state prices, discounts, “best” or “number one” claims, or numbers of customers. Say what you do instead.";
}

/** "#FreeEstimates" -> "Free Estimates", "#Number1Roofer" -> "Number 1 Roofer": hashtags are read as the words people see in them. */
export function hashtagWords(tag: string): string {
  return tag
    .replace(/^#/, "")
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, "$1 $2");
}

function firstSentences(text: string, max: number): string {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  let out = "";
  for (const sentence of sentences) {
    const next = out ? `${out} ${sentence}` : sentence;
    if (next.length > max) break;
    out = next;
  }
  return out || truncate(sentences[0] ?? text, max);
}

/**
 * Saves new words for an ad. Every changed text is checked against what the
 * business has confirmed before anything is stored; a change to the words on
 * the picture queues a fresh render.
 */
export async function updateAdText(business: Business, creativeId: string, patch: AdTextPatch): Promise<AdDetail> {
  const creative = await ownedCreative(business, creativeId);
  if (creative.archivedAt) throw conflict("Restore this ad before changing it.");
  const current = textOf(creative);
  const facts = adFacts(business);
  const problems: Record<string, string> = {};

  const hashtags = patch.hashtags ? cleanHashtags(patch.hashtags, AD_TEXT_LIMITS.hashtags) : undefined;
  const next: AdText = {
    headline: patch.headline ?? current.headline,
    subhead: patch.subhead ?? current.subhead,
    cta: patch.cta ?? current.cta,
    badge: patch.badge ?? current.badge,
    caption: patch.caption ?? current.caption,
    hashtags: hashtags ?? current.hashtags,
  };
  // Only changed words are judged: something written before a confirmation was withdrawn stays editable around it.
  for (const key of ["headline", "subhead", "cta", "badge", "caption"] as const) {
    if (next[key] === current[key]) continue;
    const text = key === "headline" ? plain(next[key]) : next[key];
    if (text && hasUnsupportedClaim(text, facts)) problems[key] = explainClaim(text, facts);
  }
  if (hashtags && hashtags.join(" ") !== current.hashtags.join(" ")) {
    const spaced = hashtags.map(hashtagWords).join(". ");
    if (hasUnsupportedClaim(spaced, facts)) problems.hashtags = explainClaim(spaced, facts);
  }
  if (Object.keys(problems).length) {
    const names = Object.keys(problems).map((k) => FIELD_NAMES[k as keyof AdText]);
    throw badRequest(`The ${names.join(" and ")} ${names.length === 1 ? "says" : "say"} something your profile does not back up.`, problems);
  }

  const pictureChanged = (["headline", "subhead", "cta", "badge"] as const).some((k) => next[k] !== current[k]);
  const copyChanged = next.caption !== current.caption || next.hashtags.join(" ") !== current.hashtags.join(" ") || pictureChanged;
  if (!pictureChanged && !copyChanged) return adDetail(business, creative.id);

  const oldHeadline = plain(current.headline);
  const newHeadline = plain(next.headline);
  const swapHeadline = (text: string) => (oldHeadline && newHeadline !== oldHeadline ? text.split(oldHeadline).join(newHeadline) : text);
  const spec: CreativeSpec = { ...creative.spec, headline: next.headline, subhead: next.subhead, cta: next.cta, badge: next.badge };
  const copy = {
    ...creative.copy,
    caption: next.caption,
    // X, Threads, Bluesky and Google use the short text; it must say the same as the caption the contractor wrote.
    shortCaption: next.caption === current.caption ? creative.copy.shortCaption : firstSentences(next.caption, 240),
    hashtags: next.hashtags,
    title: swapHeadline(creative.copy.title),
    altText: swapHeadline(creative.copy.altText),
  };
  const db = await getDb();
  await db
    .update(schema.creatives)
    .set({ spec, copy, updatedAt: new Date() })
    .where(and(eq(schema.creatives.id, creative.id), eq(schema.creatives.businessId, business.id)));
  if (pictureChanged) await requestRender(creative);
  return adDetail(business, creative.id);
}

// ───────────────────────────── actions ─────────────────────────────

export const AD_ACTIONS = ["approve", "unapprove", "archive", "unarchive", "rerender"] as const;
export type AdAction = (typeof AD_ACTIONS)[number];

export async function adAction(business: Business, creativeId: string, action: AdAction): Promise<AdDetail> {
  const creative = await ownedCreative(business, creativeId);
  const db = await getDb();
  const scope = and(eq(schema.creatives.id, creative.id), eq(schema.creatives.businessId, business.id));
  switch (action) {
    case "approve":
      if (creative.archivedAt) throw conflict("Restore this ad before approving it.");
      if (creative.status !== "ready") throw conflict("This ad is still being made. Approve it once you have seen it.");
      await db.update(schema.creatives).set({ approvedAt: new Date(), updatedAt: new Date() }).where(scope);
      break;
    case "unapprove":
      await db.update(schema.creatives).set({ approvedAt: null, updatedAt: new Date() }).where(scope);
      break;
    case "archive":
      await db.update(schema.creatives).set({ archivedAt: new Date(), updatedAt: new Date() }).where(scope);
      break;
    case "unarchive":
      await db.update(schema.creatives).set({ archivedAt: null, updatedAt: new Date() }).where(scope);
      // A render that was waiting when the ad was archived was skipped; start it again.
      if (creative.status === "queued" || creative.status === "rendering") await requestRender(creative);
      break;
    case "rerender":
      if (creative.archivedAt) throw conflict("Restore this ad before making it again.");
      if (creative.status === "queued" || creative.status === "rendering") throw conflict("This ad is already being made.");
      await requestRender(creative);
      break;
  }
  return adDetail(business, creative.id);
}

// ───────────────────────────── formats ─────────────────────────────

export function isCreativeFormat(value: unknown): value is CreativeFormat {
  return typeof value === "string" && (AD_FORMAT_ORDER as readonly string[]).includes(value);
}

export interface AdVariant {
  format: CreativeFormat;
  /** Version of the ad's words this rendition shows; the page ignores renditions of an older one. */
  revision: number;
  url: string;
  width: number;
  height: number;
}

/**
 * Renders under way in this process, keyed by ad, version and format. Two
 * requests for the same shape (a double tap, a second tab) share one render
 * instead of each storing a picture and one of them being orphaned.
 */
const variantRenders = new Map<string, Promise<Asset>>();

function renderVariantOnce(creative: Creative, format: CreativeFormat): Promise<Asset> {
  const key = `${creative.id}:${creative.revision}:${format}`;
  const running = variantRenders.get(key);
  if (running) return running;
  const started = ensureVariant(creative, format).finally(() => variantRenders.delete(key));
  variantRenders.set(key, started);
  return started;
}

const CHANGED_WHILE_RENDERING = "The words of this ad changed while this shape was being made. It is made again once the ad is ready.";

/** The ad in another shape, rendered the first time it is asked for. */
export async function adVariant(business: Business, creativeId: string, format: CreativeFormat): Promise<AdVariant> {
  const creative = await ownedCreative(business, creativeId);
  if (creative.archivedAt) throw conflict("Restore this ad first.");
  if (creative.kind !== "image") throw badRequest("Video ads come in one shape, 9:16, which every video platform takes.");
  if (creative.status !== "ready") throw conflict("This ad is still being made. Other shapes can be made once it is ready.");
  const asset = await renderVariantOnce(creative, format);
  if (asset.businessId !== business.id) throw notFound("That ad was not found.");

  // An edit during the render queued a new version: this rendition shows the old words and must not be kept or shown.
  const db = await getDb();
  const [current] = await db
    .select({ revision: schema.creatives.revision })
    .from(schema.creatives)
    .where(and(eq(schema.creatives.id, creative.id), eq(schema.creatives.businessId, business.id)));
  if (!current || current.revision !== creative.revision) {
    await db
      .update(schema.creatives)
      .set({ variants: sql`${schema.creatives.variants} - ${format}::text` })
      .where(and(eq(schema.creatives.id, creative.id), eq(schema.creatives.businessId, business.id), sql`${schema.creatives.variants} ->> ${format}::text = ${asset.id}`));
    throw conflict(CHANGED_WHILE_RENDERING);
  }
  return { format, revision: creative.revision, url: assetPath(asset), width: asset.width ?? CREATIVE_FORMATS[format].width, height: asset.height ?? CREATIVE_FORMATS[format].height };
}

// ───────────────────────────── publishing ─────────────────────────────

function zoneLabel(timezone: string): string {
  const part = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "longGeneric" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName");
  return part?.value.replace(/ Time$/, " time") ?? timezone;
}

/** Where the link to the quote page ends up, following what each platform does with links. */
function placement(platform: SocialPlatform, text: PlatformText): string {
  if (text.firstComment) return "The tracked link goes in the first comment, where Facebook does not limit links.";
  if (platform === "pinterest") return text.link ? "The Pin opens your quote page through its tracked link." : "The Pin has no link.";
  if (platform === "google_business") return text.link ? "The Book button opens your quote page through its tracked link." : "The post has no button.";
  if (text.bioLink) return `Links in this caption cannot be tapped, so it points people to the link in your profile: ${text.bioLink}`;
  if (text.link) return "The tracked link is part of the text.";
  return "This post has no link.";
}

/** Posts go out in the early evening when nothing else is planned that day. */
const SUGGESTED_HOUR = 18;
const SUGGESTION_DAYS = 21;

async function suggestedSlot(business: Business, now: Date): Promise<PublishOptions["suggested"]> {
  const zone = business.timezone;
  const start = DateTime.fromJSDate(now, { zone }).startOf("day");
  const posts = await listPosts(business, { from: start.toJSDate(), to: start.plus({ days: SUGGESTION_DAYS }).toJSDate() });
  const taken = new Set(
    posts
      .filter((p) => p.status !== "canceled" && p.status !== "failed")
      .map((p) => DateTime.fromISO(p.scheduledAt ?? p.createdAt, { zone }).toISODate()),
  );
  const earliest = DateTime.fromJSDate(now, { zone }).plus({ minutes: MIN_SCHEDULE_LEAD_MINUTES });
  let slot = start.plus({ days: 1 }).set({ hour: SUGGESTED_HOUR });
  for (let day = 0; day < SUGGESTION_DAYS; day++) {
    const candidate = start.plus({ days: day }).set({ hour: SUGGESTED_HOUR });
    if (candidate < earliest || taken.has(candidate.toISODate())) continue;
    slot = candidate;
    break;
  }
  const at = slot.toJSDate();
  return { date: slot.toISODate() ?? "", time: slot.toFormat("HH:mm"), label: `${formatDay(at, zone)} at ${formatClock(at, zone)}` };
}

/** Where this ad can go, what each platform would receive, and a suggested time. */
export async function publishOptions(business: Business, creativeId: string, now = new Date()): Promise<PublishOptions> {
  const creative = await ownedCreative(business, creativeId);
  if (creative.archivedAt) throw conflict("Restore this ad before posting it.");
  if (creative.status !== "ready" || !creative.assetId) throw conflict("This ad is still being made. Post it once it is ready.");
  const [availability, bioLinks, suggested] = await Promise.all([publishablePlatforms(business, creative.kind), ensureBioLinks(business), suggestedSlot(business, now)]);

  const platforms: PublishPlatform[] = availability.map((a) => ({
    platform: a.platform,
    label: a.label,
    account: a.account,
    publishable: a.publishable,
    message: a.message,
    fixHref: a.publishable || a.reason === "not_supported" || a.reason === "plan" ? null : SETTINGS_SOCIAL,
  }));
  const open = availability.filter((a) => a.publishable).map((a) => a.platform);
  // Each post gets its own tracked links when it is created; the preview shows where they go.
  const placeholder = shortUrl("your-link");
  const links = Object.fromEntries(open.map((p) => [p, placeholder])) as Partial<Record<SocialPlatform, string>>;
  const composed = composeTexts({ business, copy: creative.copy, kind: creative.kind, links, bioLinks, platforms: open });
  const previews: Partial<Record<SocialPlatform, PlatformPreview>> = {};
  for (const platform of open) {
    const text = composed.preview[platform];
    if (!text) continue;
    previews[platform] = { text: text.text, title: text.title ?? null, firstComment: text.firstComment ?? null, placement: placement(platform, text) };
  }
  return {
    live: !socialClient().simulated,
    timezone: business.timezone,
    timezoneLabel: zoneLabel(business.timezone),
    platforms,
    previews,
    linkPlaceholder: placeholder,
    suggested,
    today: DateTime.fromJSDate(now, { zone: business.timezone }).toISODate() ?? "",
  };
}

// ───────────────────────────── scheduled and posted ─────────────────────────────

function postRow(post: PostView, business: Pick<Business, "timezone" | "name">): AdPostRow {
  const timezone = business.timezone;
  const when = whenOf({
    status: post.status,
    scheduledAt: post.scheduledAt ? new Date(post.scheduledAt) : null,
    publishedAt: post.publishedAt ? new Date(post.publishedAt) : null,
    createdAt: new Date(post.createdAt),
  });
  return {
    id: post.id,
    status: post.status,
    whenLabel: whenLabel(when, timezone),
    simulated: post.simulated,
    results: post.results.map((r) => platformResult(r, post.simulated)),
    error: post.error,
    canCancel: post.canCancel,
    canRetry: post.canRetry,
    day: DateTime.fromJSDate(when, { zone: timezone }).toISODate() ?? "",
    timeLabel: formatClock(when, timezone),
    ad: { id: post.creative.id, kind: post.creative.kind, title: shortTitle(post.creative.title, business.name), thumbUrl: post.creative.thumbUrl },
  };
}

const CALENDAR_WEEKS = 4;

export async function adPosts(business: Business, now = new Date()): Promise<AdPostsPage> {
  const zone = business.timezone;
  const posts = (await listPosts(business, { limit: 300 })).map((p) => postRow(p, business));
  const today = DateTime.fromJSDate(now, { zone }).startOf("day");
  const monday = today.minus({ days: today.weekday - 1 });
  const weeks: AdPostsPage["weeks"] = [];
  for (let w = 0; w < CALENDAR_WEEKS; w++) {
    const start = monday.plus({ weeks: w });
    const days: CalendarDay[] = [];
    for (let d = 0; d < 7; d++) {
      const day = start.plus({ days: d });
      const date = day.toISODate() ?? "";
      days.push({
        date,
        label: day.toFormat("ccc d"),
        today: day.equals(today),
        past: day < today,
        postIds: posts
          .filter((p) => p.day === date && p.status !== "canceled")
          .reverse()
          .map((p) => p.id),
      });
    }
    weeks.push({ label: w === 0 ? "This week" : w === 1 ? "Next week" : `Week of ${start.toFormat("LLL d")}`, days });
  }
  return { posts, weeks, live: !socialClient().simulated };
}

// ───────────────────────────── results ─────────────────────────────

export const RESULT_DAYS = [30, 90, 365] as const;

export async function adResults(business: Business, days: number, now = new Date()): Promise<AdResultsPage> {
  const range = lastDaysRange(business.timezone, days, now);
  const stats = await byPost(business.id, range, { limit: 100 });
  const db = await getDb();
  const creativeIds = [...new Set(stats.map((s) => s.creativeId))];
  const creatives = creativeIds.length
    ? await db
        .select({ id: schema.creatives.id, kind: schema.creatives.kind, copy: schema.creatives.copy, thumbAssetId: schema.creatives.thumbAssetId })
        .from(schema.creatives)
        .where(and(eq(schema.creatives.businessId, business.id), inArray(schema.creatives.id, creativeIds)))
    : [];
  const thumbs = await assetsById(
    business.id,
    creatives.map((c) => c.thumbAssetId),
  );
  const byId = new Map(creatives.map((c) => [c.id, c]));
  const rows = stats.flatMap((s) => {
    const creative = byId.get(s.creativeId);
    if (!creative) return [];
    const thumb = creative.thumbAssetId ? thumbs.get(creative.thumbAssetId) : undefined;
    return [
      {
        postId: s.postId,
        ad: { id: creative.id, kind: creative.kind as AdKind, title: shortTitle(creative.copy.title, business.name), thumbUrl: thumb ? assetPath(thumb) : null },
        platforms: s.platforms,
        status: s.status,
        publishedLabel: s.publishedAt ? formatDate(s.publishedAt, business.timezone) : null,
        clicks: s.clicks,
        requests: s.leads,
        bookings: s.bookings,
        won: s.won,
        wonCents: s.revenueCents,
      },
    ];
  });
  const totals = rows.reduce(
    (t, r) => ({ clicks: t.clicks + r.clicks, requests: t.requests + r.requests, bookings: t.bookings + r.bookings, won: t.won + r.won, wonCents: t.wonCents + r.wonCents }),
    { clicks: 0, requests: 0, bookings: 0, won: 0, wonCents: 0 },
  );
  return { days, rows, totals };
}


// ───────────────────────────── social accounts settings ─────────────────────────────

/** Where each platform keeps the website link of a profile. */
const BIO_WHERE: Record<SocialPlatform, string> = {
  instagram: "Instagram: Edit profile, then Links.",
  tiktok: "TikTok: Edit profile, then Website. TikTok shows it on business accounts.",
  youtube: "YouTube: Customize channel, then Links. Put it first.",
  facebook: "Facebook Page: Edit details, then Website.",
  x: "X: Edit profile, then Website.",
  threads: "Threads: Edit profile, then Links.",
  bluesky: "Bluesky: Edit profile, then Description.",
  linkedin: "LinkedIn: Edit page, then Website.",
  pinterest: "Pinterest: Edit profile, then Website.",
  google_business: "Google Business Profile: Edit profile, then Website.",
};

/** Profile links matter most where captions cannot carry a link. */
const BIO_FIRST: SocialPlatform[] = ["instagram", "tiktok", "youtube", "facebook"];

/**
 * Everything the social accounts page shows. `sync: "never"` is used when the
 * contractor just came back from connecting: the page then syncs itself, so
 * it can say what changed.
 */
export async function socialSettings(business: Business, opts: { sync: "if_stale" | "never" }): Promise<SocialSettingsView> {
  let overview;
  try {
    overview = await socialOverview(business, { sync: opts.sync });
  } catch (err) {
    if (err instanceof HttpError || isUploadPostError(err)) overview = await socialOverview(business, { sync: "never" });
    else throw err;
  }
  const current = { ...business, social: { ...business.social, accounts: overview.accounts, targets: overview.targets } };
  let targets: SocialTargetView[] | null;
  try {
    const choices = await listTargets(current);
    targets = choices
      .filter((c) => c.connected)
      .map((c) => ({ platform: c.platform, label: c.label, noun: c.noun, required: c.required, selectedId: c.selectedId, options: c.options.map((o) => ({ id: o.id, name: o.name })), unavailable: c.unavailable }));
  } catch (err) {
    if (!isUploadPostError(err)) throw err;
    targets = null;
  }
  const connected = overview.accounts.map((a) => a.platform);
  const shown = connected.length ? connected : BIO_FIRST;
  return {
    live: overview.live,
    accounts: overview.accounts.map((a) => ({ platform: a.platform, label: PLATFORMS[a.platform].label, name: a.name, healthy: a.healthy })),
    targets,
    bioLinks: shown.flatMap((platform) => {
      const url = overview.bioLinks[platform];
      return url ? [{ platform, label: PLATFORMS[platform].label, url, where: BIO_WHERE[platform] }] : [];
    }),
    syncedLabel: overview.syncedAt ? `Checked ${timeAgo(new Date(overview.syncedAt))}` : null,
  };
}
