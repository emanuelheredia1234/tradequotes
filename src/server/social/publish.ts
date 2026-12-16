import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lt, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import sharp from "sharp";
import { newId } from "@/lib/ids";
import type { CreativeFormat, PlatformResult, PostMediaGroup, PostStatus, SocialPlatform } from "@/lib/types";
import { getBusiness } from "../businesses/service";
import { ensureVariant } from "../campaigns/render";
import { getDb, rowsOf, schema } from "../db/client";
import type { Business, Creative, Post, PostAttempt, PostTarget } from "../db/schema";
import { badRequest, conflict, notFound, serviceUnavailable } from "../http/errors";
import { enqueue } from "../jobs/queue";
import { createLink, ensureBioLinks, shortUrl } from "../links/service";
import { errorMessage, logger } from "../log";
import { assetPath, getAsset, readAsset } from "../media/assets";
import { ensureProfile, markNeedsReconnect, notePlanRefusal, publishablePlatforms } from "./accounts";
import { composeTexts } from "./captions";
import { socialClient } from "./client";
import { UploadPostError, isDeadConnectionCode, isStaleAccountCode, isUploadPostError } from "./errors";
import {
  PROVIDER_UNAVAILABLE,
  explainInboxDraft,
  explainMissingMedia,
  explainRequestFailure,
  explainResultFailure,
  explainSkipped,
  explainStalled,
  type ContractorAction,
  type Explanation,
} from "./messages";
import { PLATFORM_LABELS, isSocialPlatform, type MediaFile, type NormalisedResult, type RetryClass, type SocialClient, type UploadRef } from "./types";

export { handleWebhook } from "./webhook";

const log = logger("social");

/**
 * Post lifecycle.
 *
 * Our database is the system of record and the provider executes. A post is
 * kept here until a bounded time before it is due, then handed to the provider
 * with its date (media, profile and platforms cannot change after that, but
 * the provider then publishes on time even if this server is down). "Post
 * now", or anything due within two minutes, is sent for immediate publishing.
 *
 * One provider request carries one media file, so platforms are grouped by the
 * rendition they receive. Every request is written to `post_attempts` before
 * it is sent: a crash or a lost response is resolved by replaying the same
 * request with the same idempotency key, never by minting a new one.
 *
 * A webhook is only a trigger. What happened is always read from the status
 * endpoint, per platform, and stored per platform in `post_targets`.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Posts due sooner than this are published immediately instead of being scheduled at the provider. */
const IMMEDIATE_WINDOW_MS = 2 * MINUTE;
/** How long before its time a scheduled post is handed to the provider. */
const HANDOFF_LEAD_MS = 24 * HOUR;
/** The provider accepts dates at most 365 days ahead. */
const MAX_AHEAD_MS = 365 * 24 * HOUR;
/** Hand-off time used after the provider refused for too many pending posts: posts due within 15 minutes are never refused. */
const LATE_HANDOFF_LEAD_MS = 10 * MINUTE;
const FIRST_READ_MS = { still: 15_000, video: 30_000 } as const;
/** A scheduled job is first read this long after its time. */
const SCHEDULED_READ_GRACE_MS = 2 * MINUTE;
/** The provider itself only declares a silent request failed after an hour; we keep reading for a day, then stop. */
const READ_CEILING_MS = 24 * HOUR;
/** TikTok can release the post's address up to 24 hours after publishing, without a webhook. */
const LATE_ADDRESS_READS_MS = [1 * HOUR, 6 * HOUR, 24 * HOUR];
/** A submission claim older than this belongs to a worker that died. */
const CLAIM_STALE_MS = 10 * MINUTE;
const CLAIM_RETRY_MS = 3 * MINUTE;
/** The provider remembers an idempotency key for 24 hours; after that a resend would be a new post. */
const IDEMPOTENCY_WINDOW_MS = 23 * HOUR;
/** A post that could not be handed over this long after its time is not worth publishing any more. */
const GIVE_UP_AFTER_DUE_MS = 24 * HOUR;
const OPERATOR_RETRY_MS = 15 * MINUTE;
const MAX_CAPTION = 2200;

/** Codes of our own, stored next to the provider's in `post_targets.error_code`. */
const LOCAL = {
  canceled: "canceled",
  noAccounts: "no_connected_accounts",
  mediaMissing: "media_missing",
  submitRejected: "submit_rejected",
  unavailable: "provider_unavailable",
  stalled: "stalled",
  inboxDraft: "tiktok_inbox_draft",
  unclassified: "unclassified",
} as const;

const IMAGE_FORMATS: Record<Exclude<PostMediaGroup, "video">, CreativeFormat> = { portrait: "portrait", pin: "pin", landscape: "landscape", story: "story" };

/** Which rendition a platform receives. Platforms sharing one go out in a single provider request. */
export function mediaGroupFor(kind: "image" | "video", platform: SocialPlatform): PostMediaGroup {
  if (kind === "video") return "video";
  if (platform === "pinterest") return "pin";
  if (platform === "google_business") return "landscape";
  if (platform === "tiktok") return "story";
  return "portrait";
}

// ───────────────────────────── stored per-target detail ─────────────────────────────

/** Shape of `post_targets.raw`: what the dashboard needs beyond the columns, plus the provider entry for operators. */
interface TargetDetail {
  action: ContractorAction | null;
  retryClass: RetryClass | null;
  simulated: boolean;
  provider: Record<string, unknown> | null;
}

function detailOf(target: Pick<PostTarget, "raw">): TargetDetail {
  const raw = typeof target.raw === "object" && target.raw !== null ? (target.raw as Partial<TargetDetail>) : {};
  const actions: readonly string[] = ["reconnect", "fix_content", "wait", "check_account", "upgrade"];
  return {
    action: typeof raw.action === "string" && actions.includes(raw.action) ? raw.action : null,
    retryClass: typeof raw.retryClass === "string" ? raw.retryClass : null,
    simulated: raw.simulated === true,
    provider: typeof raw.provider === "object" && raw.provider !== null ? raw.provider : null,
  };
}

/** Column values, or SQL for counters that must be incremented in the database. */
type TargetPatch = { [K in keyof Omit<PostTarget, "postId" | "platform" | "businessId">]?: PostTarget[K] | SQL };

const bumpRetryCount = (): SQL => sql`${schema.postTargets.retryCount} + 1`;

async function patchTargets(postId: string, platforms: readonly SocialPlatform[], patch: TargetPatch): Promise<void> {
  if (!platforms.length) return;
  const db = await getDb();
  await db
    .update(schema.postTargets)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(schema.postTargets.postId, postId), inArray(schema.postTargets.platform, [...platforms])));
}

function failurePatch(errorCode: string, explanation: Explanation, extra: { status?: PostTarget["status"]; retryClass?: RetryClass | null; provider?: Record<string, unknown> | null } = {}): TargetPatch {
  const detail: TargetDetail = { action: explanation.action, retryClass: extra.retryClass ?? null, simulated: false, provider: extra.provider ?? null };
  return { status: extra.status ?? "failed", errorCode, errorMessage: explanation.message, raw: detail };
}

const refOf = (target: Pick<PostTarget, "requestId" | "jobId">): UploadRef | null =>
  // After a retry the request id is the newer of the two and names the attempt to follow.
  target.requestId ? { requestId: target.requestId } : target.jobId ? { jobId: target.jobId } : null;

const refKey = (ref: UploadRef): string => ("requestId" in ref ? `r:${ref.requestId}` : `j:${ref.jobId}`);

/** Not yet given to the provider. */
const isUnsent = (target: PostTarget) => target.status === "pending" && !target.requestId && !target.jobId;
/** Given to the provider, outcome not known yet. */
const isWaiting = (target: PostTarget) => (target.status === "pending" || target.status === "publishing") && refOf(target) !== null;

const dueTime = (post: Pick<Post, "scheduledAt" | "createdAt">): number => (post.scheduledAt ?? post.createdAt).getTime();

async function loadPost(postId: string): Promise<{ post: Post; targets: PostTarget[] } | null> {
  const db = await getDb();
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) return null;
  const targets = await db.select().from(schema.postTargets).where(eq(schema.postTargets.postId, postId)).orderBy(asc(schema.postTargets.platform));
  return { post, targets };
}

// ───────────────────────────── aggregate ─────────────────────────────

function resultOf(target: PostTarget): PlatformResult {
  return {
    platform: target.platform,
    status: target.status,
    url: target.postUrl,
    postId: target.platformPostId,
    error: target.status === "published" ? null : target.errorMessage,
    action: target.status === "published" ? null : detailOf(target).action,
  };
}

function listNames(platforms: readonly SocialPlatform[]): string {
  const names = platforms.map((p) => PLATFORM_LABELS[p]);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Recomputes the post from its targets: status, the per-platform summary for
 * the dashboard and the timeline. Skipped platforms (not connected, or
 * cancelled) do not count for or against the post.
 */
async function refreshPost(postId: string): Promise<PostStatus | null> {
  const loaded = await loadPost(postId);
  if (!loaded) return null;
  const { post, targets } = loaded;
  if (post.status === "canceled") return "canceled";

  const live = targets.filter((t) => t.status !== "skipped");
  const published = live.filter((t) => t.status === "published");
  const sent = targets.some((t) => refOf(t) !== null);
  let status: PostStatus;
  if (live.some((t) => t.status === "publishing")) status = "publishing";
  else if (live.some((t) => t.status === "pending")) status = "scheduled";
  else if (published.length === 0) status = "failed";
  else status = published.length === live.length ? "published" : "partial";

  const finished = status === "published" || status === "partial" || status === "failed";
  const notOut = targets.filter((t) => t.status === "failed" || t.status === "unknown" || (t.status === "skipped" && t.errorCode !== LOCAL.canceled));
  let failureReason: string | null = null;
  if (status === "failed") {
    if (targets.every((t) => t.status === "skipped" || t.errorCode === LOCAL.noAccounts)) failureReason = LOCAL.noAccounts;
    else if (targets.some((t) => t.errorCode === LOCAL.stalled)) failureReason = LOCAL.stalled;
    else failureReason = sent ? "platform_failed" : LOCAL.submitRejected;
  }
  const firstPublished = published.map((t) => t.publishedAt?.getTime() ?? Date.now()).sort((a, b) => a - b)[0];

  const db = await getDb();
  await db
    .update(schema.posts)
    .set({
      status,
      results: targets.map(resultOf),
      failureReason,
      error: finished && notOut.length ? `Not published to ${listNames(notOut.map((t) => t.platform))}.` : null,
      publishedAt: firstPublished ? new Date(firstPublished) : null,
      finishedAt: finished ? (post.finishedAt ?? new Date()) : null,
      updatedAt: new Date(),
    })
    // A cancel that landed while this ran must stay a cancel.
    .where(and(eq(schema.posts.id, postId), sql`${schema.posts.status} <> 'canceled'`));
  return status;
}

// ───────────────────────────── queueing ─────────────────────────────

async function queuePublish(post: Pick<Post, "id" | "businessId">, at: Date): Promise<void> {
  await enqueue("post.publish", { postId: post.id }, { runAt: at, maxAttempts: 4, priority: 40, businessId: post.businessId });
}

/**
 * Queues a status read, unless one is already waiting to run by then. Reads
 * are requested from several places (hand-off, the previous read, webhooks);
 * without this check each would start its own polling chain.
 */
async function queueSync(post: Pick<Post, "id" | "businessId">, at: Date): Promise<void> {
  const db = await getDb();
  const rows = rowsOf<{ next: string | Date | null }>(
    await db.execute(sql`select min(run_at) as next from jobs where type = 'post.sync' and status = 'queued' and payload->>'postId' = ${post.id}`),
  );
  const next = rows[0]?.next ? new Date(rows[0].next).getTime() : null;
  if (next !== null && next <= at.getTime() + 5000) return;
  await enqueue("post.sync", { postId: post.id }, { runAt: at, maxAttempts: 8, priority: 60, businessId: post.businessId });
}

/** Queues a status read for a post shortly from now; used by the webhook, where bursts of deliveries collapse into one read. */
export async function requestSync(post: Pick<Post, "id" | "businessId">, delayMs = 10_000): Promise<void> {
  await queueSync(post, new Date(Date.now() + delayMs));
}

/**
 * Only one worker may submit a post at a time: two at once could each create
 * an attempt with its own idempotency key and publish twice. The claim is a
 * conditional update; one left behind by a dead worker expires.
 */
async function claimSubmission(postId: string): Promise<boolean> {
  const db = await getDb();
  const stale = new Date(Date.now() - CLAIM_STALE_MS);
  const claimed = await db
    .update(schema.posts)
    .set({ handoffState: "submitting", updatedAt: new Date() })
    .where(and(eq(schema.posts.id, postId), sql`(${schema.posts.handoffState} <> 'submitting' or ${schema.posts.updatedAt} < ${stale.toISOString()}::timestamptz)`))
    .returning({ id: schema.posts.id });
  return claimed.length > 0;
}

async function releaseSubmission(postId: string): Promise<void> {
  const db = await getDb();
  const targets = await db.select({ requestId: schema.postTargets.requestId, jobId: schema.postTargets.jobId }).from(schema.postTargets).where(eq(schema.postTargets.postId, postId));
  await db
    .update(schema.posts)
    .set({ handoffState: targets.some((t) => refOf(t) !== null) ? "accepted" : "none", updatedAt: new Date() })
    .where(and(eq(schema.posts.id, postId), eq(schema.posts.handoffState, "submitting")));
}

// ───────────────────────────── create ─────────────────────────────

export interface CreatePostInput {
  creativeId: string;
  platforms: SocialPlatform[];
  /** Replaces the ad's generated caption. */
  caption?: string | null;
  /** Null publishes now. */
  scheduledAt: Date | null;
}

export async function createPost(business: Business, input: CreatePostInput): Promise<PostView> {
  const db = await getDb();
  const [creative] = await db
    .select()
    .from(schema.creatives)
    .where(and(eq(schema.creatives.id, input.creativeId), eq(schema.creatives.businessId, business.id)));
  if (!creative || creative.archivedAt) throw notFound("That ad was not found.");
  if (creative.status !== "ready" || !creative.assetId) throw conflict("This ad is still being made. Post it once it is ready.");

  const platforms = [...new Set(input.platforms)];
  if (!platforms.length) throw badRequest("Choose at least one place to post.", { platforms: "Choose at least one place to post." });
  const availability = await publishablePlatforms(business, creative.kind);
  const blocked = platforms.flatMap((platform) => {
    const entry = availability.find((a) => a.platform === platform);
    return entry?.publishable ? [] : [entry?.message ?? `${PLATFORM_LABELS[platform]} is not available.`];
  });
  if (blocked.length) throw badRequest("Some of the chosen places cannot take this post.", { platforms: blocked.join(" ") });

  const now = Date.now();
  const scheduledAt = input.scheduledAt ?? new Date(now);
  if (Number.isNaN(scheduledAt.getTime())) throw badRequest("Choose a valid date and time.", { scheduledAt: "Choose a valid date and time." });
  if (input.scheduledAt && scheduledAt.getTime() <= now) throw badRequest("Choose a time in the future.", { scheduledAt: "Choose a time in the future." });
  if (scheduledAt.getTime() - now > MAX_AHEAD_MS) throw badRequest("Posts can be scheduled up to a year ahead.", { scheduledAt: "Posts can be scheduled up to a year ahead." });

  const caption = (input.caption ?? "").trim() || creative.copy.caption;
  if (caption.length > MAX_CAPTION) throw badRequest("The caption is too long.", { caption: `Keep the caption under ${MAX_CAPTION} characters.` });

  const client = socialClient();
  const id = newId("pst");
  const handoffAt = new Date(Math.max(now, scheduledAt.getTime() - HANDOFF_LEAD_MS));
  await db.transaction(async (tx) => {
    await tx.insert(schema.posts).values({
      id,
      businessId: business.id,
      creativeId: creative.id,
      status: "scheduled",
      platforms,
      caption,
      scheduledAt,
      handoffAt,
      handoffState: "none",
      simulated: client.simulated,
      results: platforms.map((platform) => ({ platform, status: "pending" as const })),
    });
    for (const platform of platforms) {
      // One tracked link per platform, so a lead can be traced to the post and the place it was seen.
      const link = await createLink({ businessId: business.id, postId: id, platform }, tx);
      await tx.insert(schema.postTargets).values({ postId: id, platform, businessId: business.id, status: "pending", mediaGroup: mediaGroupFor(creative.kind, platform), linkCode: link.code });
    }
    await enqueue("post.publish", { postId: id }, { runAt: handoffAt, maxAttempts: 4, priority: 40, businessId: business.id, dedupeKey: `post.publish:${id}` }, tx);
  });
  const view = await getPostView(business.id, id);
  if (!view) throw new Error("The post was created but could not be read back.");
  return view;
}

// ───────────────────────────── hand-off ─────────────────────────────

interface SubmitContext {
  client: SocialClient;
  post: Post;
  business: Business;
  creative: Creative;
  profile: string;
  immediate: boolean;
  bioLinks: Record<string, string>;
}

type GroupMedia = { photos: MediaFile[] } | { video: MediaFile; cover: MediaFile | null };

async function loadMedia(ctx: SubmitContext, group: PostMediaGroup): Promise<GroupMedia | null> {
  const { creative, business } = ctx;
  if (group !== "video") {
    const asset = await ensureVariant(creative, IMAGE_FORMATS[group]);
    const stored = await readAsset(asset);
    if (!stored) return null;
    // TikTok photo posts take JPEG or WebP only, and JPEG is accepted everywhere else.
    const data = asset.mime === "image/jpeg" ? stored : await sharp(stored).flatten({ background: "#ffffff" }).jpeg({ quality: 90 }).toBuffer();
    return { photos: [{ data, filename: `ad-${group}.jpg`, contentType: "image/jpeg" }] };
  }
  const asset = creative.assetId ? await getAsset(creative.assetId) : null;
  if (!asset || asset.businessId !== business.id) return null;
  const data = await readAsset(asset);
  if (!data) return null;
  let cover: MediaFile | null = null;
  const thumb = creative.thumbAssetId ? await getAsset(creative.thumbAssetId) : null;
  if (thumb && thumb.businessId === business.id) {
    try {
      const image = await readAsset(thumb);
      // Reel covers must be JPEG; the stored thumbnail is WebP.
      if (image) cover = { data: await sharp(image).jpeg({ quality: 88 }).toBuffer(), filename: "cover.jpg", contentType: "image/jpeg" };
    } catch (err) {
      // The cover is cosmetic: without it the platforms pick a frame themselves.
      log.warn("could not prepare the video cover", { postId: ctx.post.id, error: errorMessage(err) });
    }
  }
  return { video: { data, filename: "ad.mp4", contentType: asset.mime || "video/mp4" }, cover };
}

/** Texts plus the per-platform options and destinations of one request. */
function requestFields(ctx: SubmitContext, kind: "image" | "video", targets: PostTarget[]): { fields: Record<string, string>; lists: Record<string, string[]> } {
  const platforms = targets.map((t) => t.platform);
  const links: Partial<Record<SocialPlatform, string>> = {};
  for (const target of targets) if (target.linkCode) links[target.platform] = shortUrl(target.linkCode);
  const { fields, lists } = composeTexts({ business: ctx.business, copy: ctx.creative.copy, kind, links, bioLinks: ctx.bioLinks, platforms, caption: ctx.post.caption });
  const destinations = ctx.business.social.targets;
  const has = (platform: SocialPlatform) => platforms.includes(platform);

  if (has("facebook")) {
    if (destinations.facebookPageId) fields.facebook_page_id = destinations.facebookPageId;
    if (kind === "video") fields.facebook_media_type = "REELS";
  }
  if (has("instagram") && kind === "video") {
    fields.media_type = "REELS";
    fields.share_to_feed = "true";
  }
  if (has("tiktok")) {
    fields.post_mode = "DIRECT_POST";
    // Without this a busy day at TikTok turns the post into a caption-less draft in the owner's inbox that no API can delete.
    fields.disable_inbox_fallback = "true";
    // TikTok's disclosure for content that promotes the account's own business.
    fields.brand_organic_toggle = "true";
  }
  if (has("youtube")) {
    fields.privacyStatus = "public";
    fields.selfDeclaredMadeForKids = "false";
  }
  if (has("linkedin") && destinations.linkedinPageId) fields.target_linkedin_page_id = destinations.linkedinPageId;
  if (has("pinterest") && destinations.pinterestBoardId) fields.pinterest_board_id = destinations.pinterestBoardId;
  if (has("google_business") && destinations.googleBusinessLocationId) fields.gbp_location_id = destinations.googleBusinessLocationId;
  return { fields, lists };
}

async function closeAttempt(attempt: PostAttempt, values: { httpStatus: number; response: unknown; requestId?: string | null; jobId?: string | null }): Promise<void> {
  const db = await getDb();
  await db
    .update(schema.postAttempts)
    .set({ httpStatus: values.httpStatus, response: values.response, requestId: values.requestId ?? attempt.requestId, jobId: values.jobId ?? attempt.jobId })
    .where(eq(schema.postAttempts.id, attempt.id));
}

/**
 * The attempt row for a request about to be sent. An earlier row for the same
 * platforms that never got an answer (crash, timeout, 5xx) is reused, so the
 * resend carries the same idempotency key.
 */
async function openAttempt(ctx: SubmitContext, group: PostMediaGroup, platforms: SocialPlatform[]): Promise<{ attempt: PostAttempt; replay: boolean }> {
  const db = await getDb();
  const externalId = `${ctx.post.id}:${ctx.post.revision}:${group}`;
  const earlier = await db
    .select()
    .from(schema.postAttempts)
    .where(and(eq(schema.postAttempts.postId, ctx.post.id), eq(schema.postAttempts.externalId, externalId)))
    .orderBy(desc(schema.postAttempts.createdAt));
  const same = (a: PostAttempt) => a.platforms.length === platforms.length && platforms.every((p) => a.platforms.includes(p));
  const open = earlier.find((a) => a.httpStatus === null && !a.requestId && !a.jobId && same(a));
  if (open) return { attempt: open, replay: true };
  const [attempt] = await db
    .insert(schema.postAttempts)
    .values({
      id: randomUUID(),
      postId: ctx.post.id,
      businessId: ctx.post.businessId,
      kind: earlier.length ? "resubmit" : "initial",
      mediaGroup: group,
      externalId,
      idempotencyKey: randomUUID(),
      platforms,
    })
    .returning();
  return { attempt, replay: false };
}

function resultPatch(platform: SocialPlatform, result: NormalisedResult): TargetPatch {
  const provider = result.raw;
  const base = { warnings: result.warnings, nextRetryAt: result.restrictedUntil };
  if (result.state === "published" || (result.state === "failed" && result.retriedIn?.success)) {
    const detail: TargetDetail = { action: null, retryClass: null, simulated: result.simulated, provider };
    return {
      ...base,
      status: "published",
      platformPostId: result.postId,
      postUrl: result.postUrl ?? result.retriedIn?.postUrl ?? null,
      publishedAt: result.publishedAt ?? new Date(),
      errorCode: null,
      errorMessage: null,
      nextRetryAt: null,
      raw: detail,
    };
  }
  if (result.state === "inbox") return { ...base, ...failurePatch(LOCAL.inboxDraft, explainInboxDraft(), { status: "unknown", retryClass: "check_account", provider }) };
  if (result.state === "skipped") return { ...base, ...failurePatch(result.errorCode ?? "profile_platform_mapping_invalid", explainSkipped(platform), { status: "skipped", retryClass: "reconnect", provider }) };
  const explanation = explainResultFailure(platform, { retryClass: result.retryClass, errorCode: result.errorCode, restrictionReason: result.restrictionReason });
  return {
    ...base,
    ...failurePatch(result.errorCode ?? LOCAL.unclassified, explanation, { status: result.retryClass === "check_account" ? "unknown" : "failed", retryClass: result.retryClass, provider }),
  };
}

/**
 * Writes provider results onto the targets they belong to. With `final`, a
 * target the provider said nothing about becomes "unknown": a request that
 * ended without reporting a platform does not prove nothing was posted there.
 */
async function applyResults(post: Pick<Post, "id" | "businessId">, targets: PostTarget[], results: NormalisedResult[], opts: { final: boolean }): Promise<void> {
  const dead: SocialPlatform[] = [];
  let stale = false;
  for (const target of targets) {
    const result = results.find((r) => r.platform === target.platform);
    if (!result) {
      if (opts.final) await patchTargets(post.id, [target.platform], failurePatch(LOCAL.stalled, explainStalled(target.platform), { status: "unknown", retryClass: "check_account" }));
      continue;
    }
    if (result.state === "pending") {
      if (target.status === "pending") await patchTargets(post.id, [target.platform], { status: "publishing" });
      continue;
    }
    await patchTargets(post.id, [target.platform], resultPatch(target.platform, result));
    if (result.state === "failed" && isDeadConnectionCode(result.errorCode)) dead.push(target.platform);
    if (isStaleAccountCode(result.errorCode)) stale = true;
  }
  await markNeedsReconnect(post.businessId, dead);
  // The connection list or a destination changed under us: read it again so the dashboard can say what to fix.
  if (stale || dead.length) await enqueue("social.sync", { businessId: post.businessId }, { dedupeKey: `social.sync:${post.businessId}`, businessId: post.businessId });
}

/** What the rest of the job should do after a group was handled. */
type GroupOutcome = { defer: Date | null };

function operatorAlert(message: string, extra: Record<string, unknown>): void {
  log.error(message, extra);
}

/**
 * Sends one media group. Returns a time when the whole job should come back
 * (rate limit, key in flight, provider credentials broken), throws for
 * outcomes the queue should retry (no response, 5xx), and otherwise leaves
 * every target of the group handed off or failed.
 */
async function submitGroup(ctx: SubmitContext, group: PostMediaGroup, groupTargets: PostTarget[]): Promise<GroupOutcome> {
  const { client, post } = ctx;
  const kind = group === "video" ? "video" : "image";
  let targets = groupTargets;

  // A refusal that names one platform (plan, daily cap) drops that platform and sends the rest again.
  for (let round = 0; round < 3 && targets.length; round++) {
    const platforms = targets.map((t) => t.platform);
    const { attempt, replay } = await openAttempt(ctx, group, platforms);
    const fail = (errorCode: string, failure: UploadPostError["failure"], which: readonly SocialPlatform[] = platforms, status: PostTarget["status"] = "failed") =>
      Promise.all(which.map((platform) => patchTargets(post.id, [platform], failurePatch(errorCode, explainRequestFailure(platform, failure), { status }))));

    if (replay) {
      // The earlier send may have arrived. Asking first avoids uploading the file a second time.
      if (ctx.immediate) {
        const status = await client.getStatus({ requestId: attempt.idempotencyKey });
        if (status.phase !== "not_found") {
          await closeAttempt(attempt, { httpStatus: 200, response: { recovered: true }, requestId: attempt.idempotencyKey });
          await patchTargets(post.id, platforms, { status: "publishing", requestId: attempt.idempotencyKey });
          return { defer: null };
        }
      }
      if (Date.now() - attempt.createdAt.getTime() > IDEMPOTENCY_WINDOW_MS) {
        // The key no longer protects against a duplicate, and whether the first send arrived cannot be known.
        await closeAttempt(attempt, { httpStatus: 0, response: { abandoned: "idempotency window passed" } });
        await Promise.all(platforms.map((p) => patchTargets(post.id, [p], failurePatch(LOCAL.stalled, explainStalled(p), { status: "unknown", retryClass: "check_account" }))));
        return { defer: null };
      }
    }

    const media = await loadMedia(ctx, group);
    if (!media) {
      await closeAttempt(attempt, { httpStatus: 0, response: { abandoned: "media missing" } });
      await patchTargets(post.id, platforms, failurePatch(LOCAL.mediaMissing, explainMissingMedia()));
      return { defer: null };
    }
    const { fields, lists } = requestFields(ctx, kind, targets);
    const base = {
      profile: ctx.profile,
      platforms,
      fields,
      lists,
      requestId: attempt.idempotencyKey,
      externalId: attempt.externalId,
      scheduledAt: ctx.immediate ? null : post.scheduledAt,
    };

    try {
      const outcome = "video" in media ? await client.uploadVideo({ ...base, video: media.video, cover: media.cover }) : await client.uploadPhotos({ ...base, photos: media.photos });
      if (outcome.kind === "scheduled") {
        await closeAttempt(attempt, { httpStatus: outcome.httpStatus, response: outcome.raw, jobId: outcome.jobId, requestId: outcome.requestId });
        await patchTargets(post.id, platforms, { jobId: outcome.jobId });
      } else if (outcome.kind === "accepted") {
        await closeAttempt(attempt, { httpStatus: outcome.httpStatus, response: outcome.raw, requestId: outcome.requestId });
        await patchTargets(post.id, platforms, { status: "publishing", requestId: outcome.requestId });
      } else if (outcome.kind === "finished") {
        await closeAttempt(attempt, { httpStatus: outcome.httpStatus, response: outcome.raw, requestId: outcome.requestId });
        if (outcome.requestId) await patchTargets(post.id, platforms, { requestId: outcome.requestId });
        await applyResults(post, targets, outcome.results, { final: true });
      } else {
        // Approval flows only exist when team members share the provider account; nothing will publish until someone there acts.
        await closeAttempt(attempt, { httpStatus: outcome.httpStatus, response: outcome.raw });
        await fail(LOCAL.submitRejected, "forbidden");
        operatorAlert("the provider is holding uploads for team approval", { postId: post.id });
      }
      return { defer: null };
    } catch (err) {
      if (!isUploadPostError(err)) throw err;
      const closed = () => closeAttempt(attempt, { httpStatus: err.httpStatus, response: err.body ?? { failure: err.failure } });
      switch (err.failure) {
        case "network":
        case "server":
          // Outcome unknown. The attempt stays open and the queue runs the job again with the same key.
          throw err;
        case "idempotency_in_flight":
          // The first send is still being processed: the same key must go again, so the attempt stays open.
          return { defer: new Date(Date.now() + 10_000) };
        // Refusals below started nothing at the provider: the attempt is closed and the next run sends a fresh one.
        case "rate_limited":
          await closed();
          return { defer: err.retryAt ?? new Date(Date.now() + MINUTE) };
        case "circuit_open":
        case "unauthorized":
        case "forbidden":
        case "account_not_found":
          await closed();
          operatorAlert("publishing is blocked: the provider rejects our credentials", { postId: post.id, status: err.httpStatus, code: err.errorCode });
          return { defer: err.retryAt ?? new Date(Date.now() + OPERATOR_RETRY_MS) };
        case "monthly_limit":
          // The provider account's monthly allowance is used up for every tenant: hold the post until an operator acts or it resets.
          await closed();
          operatorAlert("the provider's monthly upload allowance is used up", { postId: post.id });
          return { defer: new Date(Date.now() + OPERATOR_RETRY_MS) };
        case "scheduled_posts_limit": {
          // Too many posts are waiting at the provider. Posts due within 15 minutes are exempt, so hand this one over late.
          await closed();
          const late = new Date(Math.max(Date.now() + MINUTE, dueTime(post) - LATE_HANDOFF_LEAD_MS));
          const db = await getDb();
          await db.update(schema.posts).set({ handoffAt: late }).where(eq(schema.posts.id, post.id));
          operatorAlert("the provider's limit of pending scheduled posts is reached", { postId: post.id });
          return { defer: late };
        }
        case "plan_required":
          await closed();
          notePlanRefusal();
          operatorAlert("an upload was refused for the provider plan", { postId: post.id, platforms });
          if (platforms.includes("tiktok") && platforms.length > 1) {
            await fail("plan_required", err.failure, ["tiktok"]);
            targets = targets.filter((t) => t.platform !== "tiktok");
            continue;
          }
          await fail("plan_required", err.failure);
          return { defer: null };
        case "daily_platform_cap": {
          await closed();
          const capped = platforms.find((p) => p === err.platform);
          if (capped && platforms.length > 1) {
            await fail("daily_cap_reached", err.failure, [capped]);
            targets = targets.filter((t) => t.platform !== capped);
            continue;
          }
          await fail("daily_cap_reached", err.failure);
          return { defer: null };
        }
        case "no_connected_platforms":
          await closed();
          await fail(LOCAL.noAccounts, err.failure, platforms, "skipped");
          await enqueue("social.sync", { businessId: post.businessId }, { dedupeKey: `social.sync:${post.businessId}`, businessId: post.businessId });
          return { defer: null };
        case "profile_not_found":
          await closed();
          await fail(LOCAL.submitRejected, err.failure);
          // The sync notices the missing profile and clears it, so the next connect creates it again.
          await enqueue("social.sync", { businessId: post.businessId }, { dedupeKey: `social.sync:${post.businessId}`, businessId: post.businessId });
          operatorAlert("the provider does not know this business's profile", { postId: post.id });
          return { defer: null };
        default:
          await closed();
          await fail(err.retryClass === "plan" ? "plan_required" : LOCAL.submitRejected, err.failure);
          operatorAlert("an upload was refused", { postId: post.id, status: err.httpStatus, code: err.errorCode, failure: err.failure });
          return { defer: null };
      }
    }
  }
  return { defer: null };
}

/** Job: hand a post to the provider. Safe to run twice: only targets not yet handed off are sent. */
export async function publishPostJob(postId: string): Promise<Record<string, unknown>> {
  const loaded = await loadPost(postId);
  if (!loaded) return { skipped: "post not found" };
  const { post, targets } = loaded;
  if (post.status !== "scheduled" && post.status !== "publishing") return { skipped: `post is ${post.status}` };

  const now = Date.now();
  const due = dueTime(post);
  const immediate = due - now <= IMMEDIATE_WINDOW_MS;
  if (!immediate && post.handoffAt && post.handoffAt.getTime() - now > 30_000) {
    // Woken before the hand-off time (it was moved, or a duplicate job): come back then.
    await queuePublish(post, post.handoffAt);
    return { deferred: "not due for hand-off yet" };
  }
  const unsent = targets.filter(isUnsent);
  if (!unsent.length) {
    if (targets.some(isWaiting)) await queueSync(post, new Date(Math.max(now, due) + FIRST_READ_MS.still));
    return { skipped: "already handed off" };
  }
  if (!(await claimSubmission(postId))) {
    await queuePublish(post, new Date(now + CLAIM_RETRY_MS));
    return { deferred: "another worker is submitting this post" };
  }

  const client = socialClient();
  let defer: Date | null = null;
  try {
    const business = await getBusiness(post.businessId);
    const db = await getDb();
    const [creative] = await db.select().from(schema.creatives).where(eq(schema.creatives.id, post.creativeId));
    if (!business || !creative || creative.businessId !== post.businessId) {
      await patchTargets(postId, unsent.map((t) => t.platform), failurePatch(LOCAL.mediaMissing, explainMissingMedia()));
    } else {
      await db.update(schema.posts).set({ simulated: client.simulated }).where(eq(schema.posts.id, postId));
      const ctx: SubmitContext = { client, post, business, creative, profile: await ensureProfile(business), immediate, bioLinks: await ensureBioLinks(business) };
      const groups = new Map<PostMediaGroup, PostTarget[]>();
      for (const target of unsent) groups.set(target.mediaGroup, [...(groups.get(target.mediaGroup) ?? []), target]);
      for (const [group, groupTargets] of groups) {
        const outcome = await submitGroup(ctx, group, groupTargets);
        if (outcome.defer && (!defer || outcome.defer < defer)) defer = outcome.defer;
        // Keeps the claim fresh while several files upload one after another.
        await db.update(schema.posts).set({ updatedAt: new Date() }).where(eq(schema.posts.id, postId));
      }
    }
  } catch (err) {
    // Creating the profile or reading the status of a replay can fail the same ways an upload can.
    if (!isUploadPostError(err) || err.failure === "network" || err.failure === "server") throw err;
    defer = err.retryAt ?? new Date(Date.now() + OPERATOR_RETRY_MS);
    log.warn("hand-off postponed", { postId, failure: err.failure });
  } finally {
    await releaseSubmission(postId);
  }

  const after = await loadPost(postId);
  const stillUnsent = after?.targets.filter(isUnsent) ?? [];
  if (stillUnsent.length && defer) {
    if (Date.now() - due > GIVE_UP_AFTER_DUE_MS) {
      await Promise.all(stillUnsent.map((t) => patchTargets(postId, [t.platform], failurePatch(LOCAL.unavailable, explainRequestFailure(t.platform, "network")))));
    } else {
      await queuePublish(post, defer);
    }
  }
  const status = await refreshPost(postId);
  if (after?.targets.some(isWaiting)) {
    const firstRead = immediate ? Date.now() + (post.platforms.length && after.targets.some((t) => t.mediaGroup === "video") ? FIRST_READ_MS.video : FIRST_READ_MS.still) : due + SCHEDULED_READ_GRACE_MS;
    await queueSync(post, new Date(firstRead));
  }
  return { status, deferredUntil: stillUnsent.length && defer ? defer.toISOString() : null, simulated: client.simulated };
}

/** Called when the hand-off job has failed for the last time. `error` is the job's own message, for the log only. */
export async function markPostFailed(postId: string, error: string): Promise<void> {
  const loaded = await loadPost(postId);
  if (!loaded) return;
  const { post, targets } = loaded;
  if (post.status !== "scheduled" && post.status !== "publishing") return;
  const unsent = targets.filter(isUnsent);
  await Promise.all(unsent.map((t) => patchTargets(postId, [t.platform], failurePatch(LOCAL.unavailable, explainRequestFailure(t.platform, "network")))));
  await releaseSubmission(postId);
  await refreshPost(postId);
  // Anything the provider did accept still needs its outcome read.
  if (targets.some(isWaiting)) await queueSync(post, new Date(Date.now() + FIRST_READ_MS.still));
  log.error("post could not be handed to the provider", { postId, platforms: unsent.map((t) => t.platform), error: error.slice(0, 300) });
}

// ───────────────────────────── status reads ─────────────────────────────

/** A published TikTok post whose address the platform has not released yet. */
function awaitsAddress(target: PostTarget, now: number): boolean {
  if (target.platform !== "tiktok" || target.status !== "published" || target.postUrl || !target.publishedAt || detailOf(target).simulated) return false;
  return refOf(target) !== null && now - target.publishedAt.getTime() < LATE_ADDRESS_READS_MS[LATE_ADDRESS_READS_MS.length - 1] + 10 * MINUTE;
}

/** Spacing of status reads by how long the post has been publishing. Never tighter than the provider's 8-10 s status cache. */
function readInterval(elapsedMs: number, video: boolean): number {
  if (elapsedMs < MINUTE) return video ? 15_000 : 10_000;
  if (elapsedMs < 2 * MINUTE) return 15_000;
  if (elapsedMs < 5 * MINUTE) return 30_000;
  if (elapsedMs < 15 * MINUTE) return MINUTE;
  if (elapsedMs < HOUR) return 5 * MINUTE;
  if (elapsedMs < 3 * HOUR) return 15 * MINUTE;
  return HOUR;
}

/**
 * Job: read what the provider did with a post and store it per platform.
 * "Still in progress" is not an error: the next read is queued explicitly and
 * the job succeeds. After the ceiling, targets still without an answer are
 * marked "unknown" and the contractor is asked to check the account.
 */
export async function syncPostJob(postId: string): Promise<Record<string, unknown>> {
  const loaded = await loadPost(postId);
  if (!loaded) return { skipped: "post not found" };
  const { post, targets } = loaded;
  if (post.status === "canceled") return { skipped: "post was canceled" };

  const now = Date.now();
  const due = dueTime(post);
  const scope = targets.filter((t) => isWaiting(t) || awaitsAddress(t, now));
  if (!scope.length) return { status: await refreshPost(postId) };

  const client = socialClient();
  const byRef = new Map<string, { ref: UploadRef; targets: PostTarget[] }>();
  for (const target of scope) {
    const ref = refOf(target);
    if (!ref) continue;
    const entry = byRef.get(refKey(ref)) ?? { ref, targets: [] };
    entry.targets.push(target);
    byRef.set(refKey(ref), entry);
  }

  let providerBackAt: number | null = null;
  for (const { ref, targets: refTargets } of byRef.values()) {
    // A scheduled job has nothing to report before its time.
    if ("jobId" in ref && now < due - MINUTE) continue;
    let status;
    try {
      status = await client.getStatus(ref);
    } catch (err) {
      if (!isUploadPostError(err)) throw err;
      providerBackAt = Math.max(providerBackAt ?? 0, err.retryAt?.getTime() ?? now + (err.retryClass === "operator" ? OPERATOR_RETRY_MS : MINUTE));
      continue;
    }
    if (status.phase === "pending" && now >= due) {
      // Its time has come and the provider has it: show it as going out rather than as still scheduled.
      const waitingToRun = refTargets.filter((t) => t.status === "pending").map((t) => t.platform);
      await patchTargets(postId, waitingToRun, { status: "publishing" });
    } else if (status.phase === "running") await applyResults(post, refTargets, status.results, { final: false });
    else if (status.phase === "done") await applyResults(post, refTargets, status.results, { final: true });
    else if (status.phase === "approval") {
      await Promise.all(refTargets.map((t) => patchTargets(postId, [t.platform], failurePatch(LOCAL.submitRejected, explainRequestFailure(t.platform, "forbidden")))));
      operatorAlert("the provider is holding a post for team approval", { postId });
    }
    // "not_found", and "pending" before its time, change nothing: the job has not run, or the upload is not registered yet.
  }

  let after = (await loadPost(postId))?.targets ?? [];
  let waiting = after.filter(isWaiting);
  if (waiting.length && now - due > READ_CEILING_MS) {
    await Promise.all(waiting.map((t) => patchTargets(postId, [t.platform], failurePatch(LOCAL.stalled, explainStalled(t.platform), { status: "unknown", retryClass: "check_account" }))));
    log.error("gave up waiting for the provider", { postId, platforms: waiting.map((t) => t.platform) });
    after = (await loadPost(postId))?.targets ?? [];
    waiting = [];
  }

  const db = await getDb();
  await db.update(schema.posts).set({ reconcileCount: sql`${schema.posts.reconcileCount} + 1` }).where(eq(schema.posts.id, postId));
  const status = await refreshPost(postId);

  let next: number | null = null;
  if (waiting.length) {
    const notRunYet = waiting.every((t) => t.status === "pending") && now < due;
    next = notRunYet ? due + SCHEDULED_READ_GRACE_MS : now + readInterval(Math.max(0, now - due), waiting.some((t) => t.mediaGroup === "video"));
  } else {
    // Only late TikTok addresses are left: look again 1, 6 and 24 hours after publishing.
    for (const target of after.filter((t) => awaitsAddress(t, now))) {
      const base = target.publishedAt?.getTime() ?? now;
      const at = LATE_ADDRESS_READS_MS.map((offset) => base + offset).find((time) => time > now + MINUTE);
      if (at && (next === null || at < next)) next = at;
    }
  }
  if (next !== null && providerBackAt !== null) next = Math.max(next, providerBackAt);
  if (next !== null) await queueSync(post, new Date(next));
  return { status, waiting: waiting.map((t) => t.platform), nextReadAt: next ? new Date(next).toISOString() : null };
}

// ───────────────────────────── cancel and retry ─────────────────────────────

function providerDown(err: unknown): never {
  if (isUploadPostError(err)) throw serviceUnavailable(PROVIDER_UNAVAILABLE);
  throw err;
}

async function ownPost(business: Pick<Business, "id">, postId: string): Promise<{ post: Post; targets: PostTarget[] }> {
  const loaded = await loadPost(postId);
  // Another business's post answers exactly like one that does not exist.
  if (!loaded || loaded.post.businessId !== business.id) throw notFound("That post was not found.");
  return loaded;
}

export type CancelResult = { canceled: true } | { canceled: false; tooLateFor: SocialPlatform[] };

const canceledPatch: TargetPatch = { status: "skipped", errorCode: LOCAL.canceled, errorMessage: null };

/**
 * Cancels a scheduled post. Before hand-off this is a local change; after it,
 * each scheduled job is deleted at the provider, which refuses once a job is
 * within a minute of publishing. Platforms that could not be stopped keep
 * going and are reported back.
 */
export async function cancelPost(business: Pick<Business, "id">, postId: string): Promise<CancelResult> {
  const { post } = await ownPost(business, postId);
  if (post.status === "canceled") return { canceled: true };
  if (post.status !== "scheduled" && post.status !== "publishing") throw conflict("This post has already gone out, so it cannot be canceled here.");
  if (!(await claimSubmission(postId))) throw conflict("This post is being sent right now. Try again in a minute.");

  const tooLateFor: SocialPlatform[] = [];
  try {
    const targets = (await loadPost(postId))?.targets ?? [];
    await patchTargets(postId, targets.filter(isUnsent).map((t) => t.platform), canceledPatch);

    const client = socialClient();
    const jobs = new Map<string, PostTarget[]>();
    for (const target of targets.filter(isWaiting)) {
      // An upload already running (no scheduled job to delete) cannot be stopped.
      if (target.status === "publishing" || !target.jobId) tooLateFor.push(target.platform);
      else jobs.set(target.jobId, [...(jobs.get(target.jobId) ?? []), target]);
    }
    for (const [jobId, jobTargets] of jobs) {
      const platforms = jobTargets.map((t) => t.platform);
      let outcome = await client.cancelScheduled(jobId);
      if (outcome.kind === "not_found") {
        // Unknown to the scheduler: either it already ran (then the status knows it) or it never existed.
        const status = await client.getStatus({ jobId });
        outcome = status.phase === "not_found" ? { kind: "cancelled" } : { kind: "too_late" };
      }
      if (outcome.kind === "cancelled") await patchTargets(postId, platforms, canceledPatch);
      else {
        await patchTargets(postId, platforms, { status: "publishing" });
        tooLateFor.push(...platforms);
      }
    }
  } catch (err) {
    await releaseSubmission(postId);
    await refreshPost(postId);
    providerDown(err);
  }

  const db = await getDb();
  if (tooLateFor.length === 0) {
    const remaining = (await loadPost(postId))?.targets ?? [];
    await db
      .update(schema.posts)
      .set({ status: "canceled", canceledAt: new Date(), handoffState: "none", results: remaining.map(resultOf), error: null, failureReason: null, updatedAt: new Date() })
      .where(eq(schema.posts.id, postId));
    return { canceled: true };
  }
  await releaseSubmission(postId);
  await refreshPost(postId);
  await queueSync(post, new Date(Date.now() + FIRST_READ_MS.still));
  return { canceled: false, tooLateFor };
}

export interface RetryResult {
  /** Sent again; their outcome will follow. */
  retried: SocialPlatform[];
  /** Left alone because whether the first try went out is not known. */
  needsCheck: SocialPlatform[];
}

/**
 * Tries the failed platforms of a post again. Platforms the provider received
 * are retried there (it reuses the media it stored and never repeats a
 * platform that succeeded); platforms that never reached it are sent as a new
 * upload. A request with a platform whose outcome is unknown is not retried:
 * the provider's retry would send that platform again as well.
 */
export async function retryPost(business: Pick<Business, "id">, postId: string): Promise<RetryResult> {
  const { post, targets } = await ownPost(business, postId);
  if (post.status !== "failed" && post.status !== "partial") throw conflict("Only posts that failed can be tried again.");
  const failed = targets.filter((t) => t.status === "failed");
  const unknown = targets.filter((t) => t.status === "unknown");
  if (!failed.length) {
    throw conflict(unknown.length ? `Check your ${listNames(unknown.map((t) => t.platform))} account first: we could not confirm whether this was posted there.` : "There is nothing to try again on this post.");
  }
  if (!(await claimSubmission(postId))) throw conflict("This post is being sent right now. Try again in a minute.");

  const client = socialClient();
  const retried: SocialPlatform[] = [];
  const needsCheck: SocialPlatform[] = [];
  const cleared = { errorCode: null, errorMessage: null, nextRetryAt: null, raw: null };
  const resubmit = async (platforms: SocialPlatform[]) => {
    await patchTargets(postId, platforms, { ...cleared, status: "pending", requestId: null, jobId: null, retryCount: bumpRetryCount() });
    retried.push(...platforms);
  };

  try {
    await resubmit(failed.filter((t) => refOf(t) === null).map((t) => t.platform));

    const byRef = new Map<string, { ref: UploadRef; failed: PostTarget[] }>();
    for (const target of failed) {
      const ref = refOf(target);
      if (!ref) continue;
      const entry = byRef.get(refKey(ref)) ?? { ref, failed: [] };
      entry.failed.push(target);
      byRef.set(refKey(ref), entry);
    }
    for (const { ref, failed: refFailed } of byRef.values()) {
      const key = refKey(ref);
      if (unknown.some((t) => refOf(t) !== null && refKey(refOf(t) as UploadRef) === key)) {
        needsCheck.push(...refFailed.map((t) => t.platform));
        continue;
      }
      const platforms = refFailed.map((t) => t.platform);
      const outcome = await client.retryFailed(ref);
      if (outcome.kind === "retried") {
        const db = await getDb();
        await db.insert(schema.postAttempts).values({
          id: randomUUID(),
          postId,
          businessId: post.businessId,
          kind: "retry",
          mediaGroup: refFailed[0].mediaGroup,
          externalId: `${post.id}:${post.revision}:${refFailed[0].mediaGroup}`,
          idempotencyKey: randomUUID(),
          requestId: outcome.requestId,
          jobId: outcome.jobId,
          platforms,
          httpStatus: 200,
          response: outcome.raw,
        });
        await patchTargets(postId, platforms, { ...cleared, status: "publishing", requestId: outcome.requestId, jobId: outcome.jobId ?? refFailed[0].jobId, retryCount: bumpRetryCount() });
        retried.push(...platforms);
      } else if (outcome.kind === "nothing_to_retry") {
        // An earlier retry already published these: follow that request and let the status read confirm it.
        for (const target of refFailed) {
          const requestId = outcome.publishedIn[target.platform];
          if (requestId) {
            await patchTargets(postId, [target.platform], { ...cleared, status: "publishing", requestId });
            retried.push(target.platform);
          }
        }
      } else if (outcome.kind === "media_expired" || outcome.kind === "not_found") {
        // The provider no longer has the upload: send it again from our own copy.
        await resubmit(platforms);
      }
      // job_not_finished: the scheduled job has not run; nothing to retry yet.
    }
  } catch (err) {
    await releaseSubmission(postId);
    await refreshPost(postId);
    providerDown(err);
  }

  await releaseSubmission(postId);
  if (!retried.length) {
    if (needsCheck.length) throw conflict(`Check your ${listNames(unknown.map((t) => t.platform))} account first: we could not confirm whether this was posted there.`);
    throw conflict("This post is still being published. Check back in a few minutes.");
  }
  await refreshPost(postId);
  const now = (await loadPost(postId))?.targets ?? [];
  if (now.some(isUnsent)) await queuePublish(post, new Date());
  if (now.some(isWaiting)) await queueSync(post, new Date(Date.now() + FIRST_READ_MS.still));
  return { retried, needsCheck };
}

// ───────────────────────────── reading ─────────────────────────────

export interface PostView {
  id: string;
  status: PostStatus;
  platforms: SocialPlatform[];
  caption: string;
  /** ISO timestamps. */
  scheduledAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  /** True when no publishing key is configured: nothing was really posted. */
  simulated: boolean;
  results: PlatformResult[];
  /** One-line summary of what did not go out, in our own words. */
  error: string | null;
  canCancel: boolean;
  canRetry: boolean;
  creative: { id: string; kind: "image" | "video"; title: string; thumbUrl: string | null };
}

type PostRow = { post: Post; creative: Pick<Creative, "id" | "kind" | "copy" | "thumbAssetId"> };

async function toViews(rows: PostRow[]): Promise<PostView[]> {
  const db = await getDb();
  const thumbIds = [...new Set(rows.map((r) => r.creative.thumbAssetId).filter((id): id is string => Boolean(id)))];
  const thumbs = thumbIds.length ? await db.select().from(schema.assets).where(inArray(schema.assets.id, thumbIds)) : [];
  return rows.map(({ post, creative }) => {
    const thumb = thumbs.find((a) => a.id === creative.thumbAssetId && a.businessId === post.businessId);
    return {
      id: post.id,
      status: post.status,
      platforms: post.platforms.filter(isSocialPlatform),
      caption: post.caption,
      scheduledAt: post.scheduledAt?.toISOString() ?? null,
      publishedAt: post.publishedAt?.toISOString() ?? null,
      createdAt: post.createdAt.toISOString(),
      simulated: post.simulated,
      results: post.results,
      error: post.error,
      canCancel: post.status === "scheduled",
      canRetry: (post.status === "failed" || post.status === "partial") && post.results.some((r) => r.status === "failed"),
      creative: { id: creative.id, kind: creative.kind, title: creative.copy.title, thumbUrl: thumb ? assetPath(thumb) : null },
    };
  });
}

const postColumns = {
  post: schema.posts,
  creative: { id: schema.creatives.id, kind: schema.creatives.kind, copy: schema.creatives.copy, thumbAssetId: schema.creatives.thumbAssetId },
};

export async function getPostView(businessId: string, postId: string): Promise<PostView | null> {
  const db = await getDb();
  const rows = await db
    .select(postColumns)
    .from(schema.posts)
    .innerJoin(schema.creatives, eq(schema.creatives.id, schema.posts.creativeId))
    .where(and(eq(schema.posts.id, postId), eq(schema.posts.businessId, businessId)));
  return (await toViews(rows))[0] ?? null;
}

export interface PostRange {
  /** Inclusive. */
  from?: Date | null;
  /** Exclusive. */
  to?: Date | null;
  limit?: number;
}

/** A business's posts by the time they go (or went) out, newest first. */
export async function listPosts(business: Pick<Business, "id">, range: PostRange = {}): Promise<PostView[]> {
  const db = await getDb();
  const when = sql<Date>`coalesce(${schema.posts.scheduledAt}, ${schema.posts.createdAt})`;
  const conditions = [eq(schema.posts.businessId, business.id)];
  if (range.from) conditions.push(gte(when, range.from));
  if (range.to) conditions.push(lt(when, range.to));
  const rows = await db
    .select(postColumns)
    .from(schema.posts)
    .innerJoin(schema.creatives, eq(schema.creatives.id, schema.posts.creativeId))
    .where(and(...conditions))
    .orderBy(desc(when), desc(schema.posts.id))
    .limit(Math.min(Math.max(range.limit ?? 200, 1), 500));
  return toViews(rows);
}

/** The post a provider id belongs to, for the webhook. Looks at attempts first: a post collects several ids over retries. */
export async function findPostByProviderIds(ids: { externalId?: string | null; jobId?: string | null; requestId?: string | null }): Promise<{ post: Post; attemptId: string | null } | null> {
  const db = await getDb();
  const byPost = async (postId: string, attemptId: string | null) => {
    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
    return post ? { post, attemptId } : null;
  };
  const lookups: { value: string | null | undefined; attempt: AnyPgColumn; target: AnyPgColumn | null }[] = [
    { value: ids.externalId, attempt: schema.postAttempts.externalId, target: null },
    { value: ids.jobId, attempt: schema.postAttempts.jobId, target: schema.postTargets.jobId },
    { value: ids.requestId, attempt: schema.postAttempts.requestId, target: schema.postTargets.requestId },
  ];
  for (const lookup of lookups) {
    if (!lookup.value) continue;
    const [attempt] = await db
      .select({ id: schema.postAttempts.id, postId: schema.postAttempts.postId })
      .from(schema.postAttempts)
      .where(eq(lookup.attempt, lookup.value))
      .orderBy(desc(schema.postAttempts.createdAt))
      .limit(1);
    if (attempt) return byPost(attempt.postId, attempt.id);
    if (lookup.target) {
      const [target] = await db.select({ postId: schema.postTargets.postId }).from(schema.postTargets).where(eq(lookup.target, lookup.value)).limit(1);
      if (target) return byPost(target.postId, null);
    }
  }
  return null;
}

/** Remembers the request id a scheduled job ran under, once a webhook reveals it. */
export async function noteAttemptRequestId(attemptId: string, requestId: string): Promise<void> {
  const db = await getDb();
  await db.update(schema.postAttempts).set({ requestId }).where(and(eq(schema.postAttempts.id, attemptId), isNull(schema.postAttempts.requestId)));
}
