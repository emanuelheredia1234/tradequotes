import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { newLinkCode } from "@/lib/ids";
import { PLATFORM_ORDER } from "@/lib/labels";
import type { LeadSource, SocialPlatform } from "@/lib/types";
import { quoteUrl } from "../businesses/service";
import { getDb, rowsOf, schema, type DbOrTx } from "../db/client";
import type { Business, Link, Post } from "../db/schema";
import { appUrl } from "../env";

/** Where a tracked link is placed. Social platforms plus the other surfaces a contractor shares the quote page on. */
export type LinkPlatform = SocialPlatform | "email" | "qr" | "website";

export interface NewLink {
  businessId: string;
  /** Set for a post's own link; null for permanent links such as the profile ("bio") link. */
  postId?: string | null;
  platform?: LinkPlatform | null;
  label?: string;
}

/** The parts of a post that shape its campaign name. A `Post` row fits; `angle` comes from its creative. */
export type LinkPost = Pick<Post, "id"> & Partial<Pick<Post, "publishedAt" | "scheduledAt" | "createdAt">> & { angle?: string | null };

export interface ResolvedLink {
  link: Link;
  business: Pick<Business, "id" | "slug" | "tradeId" | "timezone">;
  post: LinkPost | null;
}

export interface SourceInput {
  /** `src` value the quote page was opened with. */
  code?: string | null;
  /** UTM values keyed either `source` / `medium` / ... or `utm_source` / `utm_medium` / ... */
  utm?: Record<string, string | undefined>;
  referrer?: string | null;
  userAgent?: string | null;
}

/** Label of the one permanent profile link each platform gets. */
export const BIO_LABEL = "bio";

/** A bio-link visitor is matched to a post published at most this long before the visit (playbook 8.1). */
const MODELED_WINDOW_HOURS = 72;

const SOCIAL_PLATFORMS: ReadonlySet<string> = new Set(PLATFORM_ORDER);
const LINK_PLATFORMS: ReadonlySet<string> = new Set([...PLATFORM_ORDER, "email", "qr", "website"]);
const CODE_PATTERN = /^[a-z0-9]{4,16}$/;
/** The slug shape businesses are created with; anything else could steer the path away from the quote page. */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,60}$/;
const CONTROL_CHARS = /\p{Cc}/gu;
const EMAIL_LIKE = /[^\s@]@[^\s@]/;
/** A phone number inside other text: ten digits in a row, or the 3-3-4 North American shape with separators. */
const PHONE_INSIDE = /\d{10,}|\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;

/** Codes are issued lowercase, so a code typed in capitals from a video end card still resolves. */
export function normalizeCode(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toLowerCase();
  return CODE_PATTERN.test(code) ? code : null;
}

/** Lowercase URL-safe token: GA4 treats `Meta` and `meta` as different values, so everything is lowercased. */
function token(value: string, max = 60): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");
}

/** Link labels are written by contractors and end up in URLs; one that looks like contact details is not used. */
function labelToken(label: string): string {
  if (EMAIL_LIKE.test(label) || label.replace(/\D/g, "").length >= 7) return "";
  return token(label, 40);
}

export async function createLink(input: NewLink, tx?: DbOrTx): Promise<Link> {
  const db = tx ?? (await getDb());
  const values = {
    businessId: input.businessId,
    postId: input.postId ?? null,
    platform: input.platform ?? null,
    label: (input.label ?? "").replace(CONTROL_CHARS, "").trim().slice(0, 60),
  };
  for (let attempt = 0; attempt < 6; attempt++) {
    // A clash is skipped rather than raised: a unique-violation error would abort the caller's transaction.
    const [link] = await db
      .insert(schema.links)
      .values({ code: newLinkCode(), ...values })
      .onConflictDoNothing({ target: schema.links.code })
      .returning();
    if (link) return link;
  }
  throw new Error("Could not allocate a free link code.");
}

export function shortUrl(code: string): string {
  return appUrl() + "/l/" + code;
}

async function bioCodes(db: DbOrTx, businessId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ code: schema.links.code, platform: schema.links.platform })
    .from(schema.links)
    .where(and(eq(schema.links.businessId, businessId), isNull(schema.links.postId), eq(schema.links.label, BIO_LABEL)))
    .orderBy(asc(schema.links.createdAt), asc(schema.links.code));
  const codes = new Map<string, string>();
  // The oldest link wins so the address a contractor already pasted into a profile never changes.
  for (const row of rows) if (row.platform && !codes.has(row.platform)) codes.set(row.platform, row.code);
  return codes;
}

/**
 * The permanent profile link of every platform, as full short URLs. Captions
 * on Instagram, TikTok and YouTube Shorts are not clickable, so this is the
 * link most visitors actually use. Missing links are created on first call.
 */
export async function ensureBioLinks(business: Pick<Business, "id">): Promise<Record<SocialPlatform, string>> {
  const db = await getDb();
  let codes = await bioCodes(db, business.id);
  if (PLATFORM_ORDER.some((platform) => !codes.has(platform))) {
    codes = await db.transaction(async (tx) => {
      // Two first calls at once must not both create a link for the same platform.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"bio-links:" + business.id}))`);
      const current = await bioCodes(tx, business.id);
      for (const platform of PLATFORM_ORDER) {
        if (current.has(platform)) continue;
        const link = await createLink({ businessId: business.id, platform, label: BIO_LABEL }, tx);
        current.set(platform, link.code);
      }
      return current;
    });
  }
  const urls = {} as Record<SocialPlatform, string>;
  for (const platform of PLATFORM_ORDER) {
    const code = codes.get(platform);
    if (!code) throw new Error(`No profile link exists for ${platform}.`);
    urls[platform] = shortUrl(code);
  }
  return urls;
}

interface Utm {
  source: string;
  medium: string;
  campaign: string;
  content: string;
}

function postMonth(date: Date, timezone: string): string {
  const local = DateTime.fromJSDate(date, { zone: timezone });
  return (local.isValid ? local : DateTime.fromJSDate(date, { zone: "utc" })).toFormat("yyyy-MM");
}

/** UTM values per playbook section 8.1. The medium of an organic link never contains "cp", "ppc" or "paid" (GA4 would class it as paid). */
function utmFor(link: Pick<Link, "platform" | "postId" | "label" | "createdAt">, business: Pick<Business, "tradeId" | "timezone">, post?: LinkPost | null): Utm {
  const postId = post?.id ?? link.postId;
  const label = labelToken(link.label);
  const content = postId ? "p" + token(postId) : label || "link";
  const platform = link.platform;

  if (platform === "google_business") {
    // Google documents no convention for profile posts; google / organic lands in Organic Search.
    return { source: "google", medium: "organic", campaign: postId ? "gbp-post" : label || BIO_LABEL, content: postId ? content : label || BIO_LABEL };
  }
  if (platform && SOCIAL_PLATFORMS.has(platform)) {
    if (!postId) return { source: platform, medium: "social", campaign: label || BIO_LABEL, content: label || BIO_LABEL };
    const when = post?.publishedAt ?? post?.scheduledAt ?? post?.createdAt ?? link.createdAt;
    const angle = post?.angle ? token(post.angle) : "";
    const campaign = [postMonth(when, business.timezone), token(business.tradeId) || "general", angle].filter(Boolean).join("-");
    return { source: platform, medium: "social", campaign, content };
  }
  if (platform === "email") return { source: "tradequotes", medium: "email", campaign: label || "email", content };
  if (platform === "qr") return { source: "qr", medium: "offline", campaign: label || "qr", content };
  if (platform === "website") return { source: "website", medium: "referral", campaign: label || "website", content };
  return { source: "tradequotes", medium: "link", campaign: label || "link", content };
}

/**
 * The quote page address a short link forwards to. `src` carries the link code
 * for server-side attribution; the UTM values are campaign- or post-level only
 * and never contain anything about a person.
 */
export function destinationFor(
  link: Pick<Link, "code" | "platform" | "postId" | "label" | "createdAt">,
  business: Pick<Business, "slug" | "tradeId" | "timezone">,
  post?: LinkPost | null,
): string {
  // The destination is always this site's quote page; a slug that would leave it sends the visitor home instead.
  if (!SLUG_PATTERN.test(business.slug)) return appUrl() + "/";
  const url = new URL(quoteUrl(business));
  const utm = utmFor(link, business, post);
  url.searchParams.set("src", link.code);
  url.searchParams.set("utm_source", utm.source);
  url.searchParams.set("utm_medium", utm.medium);
  url.searchParams.set("utm_campaign", utm.campaign);
  url.searchParams.set("utm_content", utm.content);
  return url.toString();
}

/** Everything the redirect needs, in one query. Null for unknown or malformed codes. */
export async function lookupLink(rawCode: string): Promise<ResolvedLink | null> {
  const code = normalizeCode(rawCode);
  if (!code) return null;
  const db = await getDb();
  const [row] = await db
    .select({
      link: schema.links,
      business: { id: schema.businesses.id, slug: schema.businesses.slug, tradeId: schema.businesses.tradeId, timezone: schema.businesses.timezone },
      postId: schema.posts.id,
      publishedAt: schema.posts.publishedAt,
      scheduledAt: schema.posts.scheduledAt,
      postCreatedAt: schema.posts.createdAt,
      angle: sql<string | null>`${schema.creatives.spec}->>'angle'`,
    })
    .from(schema.links)
    .innerJoin(schema.businesses, eq(schema.businesses.id, schema.links.businessId))
    // A link only ever describes a post of its own business.
    .leftJoin(schema.posts, and(eq(schema.posts.id, schema.links.postId), eq(schema.posts.businessId, schema.links.businessId)))
    .leftJoin(schema.creatives, eq(schema.creatives.id, schema.posts.creativeId))
    .where(eq(schema.links.code, code));
  if (!row) return null;
  const post = row.postId && row.postCreatedAt ? { id: row.postId, publishedAt: row.publishedAt, scheduledAt: row.scheduledAt, createdAt: row.postCreatedAt, angle: row.angle } : null;
  return { link: row.link, business: row.business, post };
}

/** A link by code, only if it belongs to this business. */
export async function findBusinessLink(businessId: string, rawCode: string | null | undefined): Promise<Pick<Link, "code" | "platform" | "postId"> | null> {
  const code = normalizeCode(rawCode);
  if (!code) return null;
  const db = await getDb();
  const [link] = await db
    .select({ code: schema.links.code, platform: schema.links.platform, postId: schema.links.postId })
    .from(schema.links)
    .where(and(eq(schema.links.code, code), eq(schema.links.businessId, businessId)));
  return link ?? null;
}

/**
 * Counts one click: the counter on the link and the `link_click` event are
 * written by a single statement, so they can never disagree.
 */
export async function recordClick(link: Pick<Link, "code" | "platform" | "postId">, visit: { inApp: string | null; mobile: boolean }): Promise<void> {
  const db = await getDb();
  const meta = JSON.stringify({ platform: link.platform, postId: link.postId, inApp: visit.inApp, device: visit.mobile ? "mobile" : "desktop" });
  await db.execute(sql`
    with hit as (
      update links set clicks = clicks + 1 where code = ${link.code} returning business_id
    )
    insert into events (business_id, type, link_code, meta)
    select business_id, 'link_click', ${link.code}, ${meta}::jsonb from hit
  `);
}

/** In-app browser family from user-agent substrings. Only a hint: the platforms document none of them. */
export function inAppBrowser(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  // Instagram first: it is a Meta app and some builds also carry Facebook's tokens.
  if (/Instagram/i.test(userAgent)) return "instagram";
  if (/musical_ly|BytedanceWebview|TikTok/i.test(userAgent)) return "tiktok";
  if (/LinkedInApp/i.test(userAgent)) return "linkedin";
  if (/FBAN|FBAV|FB_IAB/.test(userAgent)) return "facebook";
  return null;
}

function cleanUtm(utm: SourceInput["utm"], key: string, max: number): string | null {
  const raw = utm?.[key] ?? utm?.["utm_" + key];
  if (typeof raw !== "string") return null;
  // Campaign values describe a post or a campaign; anything shaped like an email address or phone number is not ours to keep.
  if (raw.includes("@") || PHONE_INSIDE.test(raw)) return null;
  const value = raw
    .slice(0, 400)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9_.]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, max)
    .replace(/[-.]+$/, "");
  return value || null;
}

/** Origin and path of the referring page. Query strings and fragments can carry search terms, tokens and addresses. */
function cleanReferrer(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  let url: URL;
  try {
    url = new URL(raw.slice(0, 2000).replace(CONTROL_CHARS, "").trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.origin.length > 200) return null;
  const full = url.origin + url.pathname;
  // Some webmail and profile URLs carry an address in the path.
  if (full.length > 200 || /@|%40/i.test(url.pathname)) return url.origin;
  return full;
}

/** Platform implied by UTM values when no tracked link identifies it (a link shared by hand, a stripped `src`). */
function platformFromUtm(source: string | null, medium: string | null): string | null {
  if (source && LINK_PLATFORMS.has(source)) return source;
  if (source === "google" && medium === "organic") return "google_business";
  if (medium === "email") return "email";
  return null;
}

/** Most recent post that really went out on a platform inside the modeling window, if any. */
async function latestPostOn(businessId: string, platform: string, now: Date): Promise<string | null> {
  const db = await getDb();
  const since = new Date(now.getTime() - MODELED_WINDOW_HOURS * 3_600_000);
  // Per-platform rows are the truth when they exist (a "partial" post failed somewhere); posts without them fall back to the post itself.
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      select p.id
      from posts p
      left join post_targets t on t.post_id = p.id and t.platform = ${platform}
      where p.business_id = ${businessId}
        and p.simulated = false
        and p.status in ('published', 'partial')
        and p.platforms @> ${JSON.stringify([platform])}::jsonb
        and (t.post_id is null or t.status = 'published')
        and coalesce(t.published_at, p.published_at) > ${since.toISOString()}::timestamptz
        and coalesce(t.published_at, p.published_at) <= ${now.toISOString()}::timestamptz
      order by coalesce(t.published_at, p.published_at) desc, p.id
      limit 1
    `),
  );
  return rows[0]?.id ?? null;
}

/**
 * Builds the attribution stored on a lead.
 *
 * - exact: the code is a post's own link of this business.
 * - modeled: the code is a profile link; the visitor is matched to the latest
 *   post on that platform in the previous 72 hours.
 * - Codes of other businesses and unknown codes are ignored.
 *
 * UTM values, referrer and user agent come from the browser and are treated as
 * hostile: reduced to a small character set, length-limited, never trusted to
 * name a post.
 */
export async function resolveSource(business: Pick<Business, "id">, input: SourceInput, now: Date = new Date()): Promise<LeadSource> {
  const utmSource = cleanUtm(input.utm, "source", 64);
  const utmMedium = cleanUtm(input.utm, "medium", 64);
  const inApp = inAppBrowser(input.userAgent);
  const source: LeadSource = {
    code: null,
    // Tapping a link inside an app is the only way into its in-app browser, so the family names the source when nothing better does.
    platform: platformFromUtm(utmSource, utmMedium) ?? inApp,
    postId: null,
    utmSource,
    utmMedium,
    utmCampaign: cleanUtm(input.utm, "campaign", 100),
    utmContent: cleanUtm(input.utm, "content", 100),
    referrer: cleanReferrer(input.referrer),
    inApp,
    confidence: null,
  };

  const code = normalizeCode(input.code);
  if (!code) return source;
  const db = await getDb();
  const [link] = await db
    .select({ code: schema.links.code, platform: schema.links.platform, postId: schema.links.postId, ownPostId: schema.posts.id })
    .from(schema.links)
    .leftJoin(schema.posts, and(eq(schema.posts.id, schema.links.postId), eq(schema.posts.businessId, schema.links.businessId)))
    .where(and(eq(schema.links.code, code), eq(schema.links.businessId, business.id)));
  if (!link) return source;

  source.code = link.code;
  source.platform = link.platform ?? source.platform;
  if (link.postId) {
    if (link.ownPostId) {
      source.postId = link.ownPostId;
      source.confidence = "exact";
    }
    return source;
  }
  if (link.platform && SOCIAL_PLATFORMS.has(link.platform)) {
    const postId = await latestPostOn(business.id, link.platform, now);
    if (postId) {
      source.postId = postId;
      source.confidence = "modeled";
    }
  }
  return source;
}
