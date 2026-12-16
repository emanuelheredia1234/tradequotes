import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type {
  AssetKind,
  BookingKind,
  BookingStatus,
  BrandKit,
  BusinessProfile,
  BusinessSettings,
  CreativeCopy,
  CreativeFormat,
  CreativeSpec,
  EstimateFlags,
  EstimateLineItem,
  EstimateStatus,
  EstimateTier,
  EventType,
  LeadAnswer,
  LeadSource,
  LeadStatus,
  LeadTiming,
  OnboardingState,
  PhotoAnalysis,
  PlatformResult,
  PostMediaGroup,
  PostStatus,
  PostTargetStatus,
  ServiceQuestion,
  ServiceUnit,
  SocialPlatform,
  SocialState,
} from "@/lib/types";

const bytea = customType<{ data: Buffer; driverData: Uint8Array }>({
  dataType() {
    return "bytea";
  },
  fromDriver(value) {
    return Buffer.isBuffer(value) ? value : Buffer.from(value);
  },
});

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();

// ───────────────────────────── Accounts ─────────────────────────────

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  name: text("name").notNull().default(""),
  /** Platform operator: sees system status and every business. The first account created is an admin. */
  isAdmin: boolean("is_admin").notNull().default(false),
  createdAt: createdAt(),
  lastLoginAt: ts("last_login_at"),
});

export const sessions = pgTable(
  "sessions",
  {
    /** SHA-256 of the cookie token; the raw token never touches the database. */
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: ts("expires_at").notNull(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const passwordResets = pgTable("password_resets", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: createdAt(),
});

/** Small key/value store for instance-level state (generated app secret, etc.). */
export const appConfig = pgTable("app_config", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: updatedAt(),
});

// ───────────────────────────── Businesses ─────────────────────────────

export const businesses = pgTable(
  "businesses",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Public handle used in the quote page URL: /q/<slug>. */
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    websiteUrl: text("website_url"),
    /** Trade pack id, e.g. "roofing". */
    tradeId: text("trade_id").notNull().default("general"),
    phone: text("phone"),
    email: text("email"),
    addressLine: text("address_line"),
    city: text("city"),
    region: text("region"),
    postalCode: text("postal_code"),
    timezone: text("timezone").notNull().default("America/New_York"),
    logoAssetId: text("logo_asset_id"),
    brand: jsonb("brand").$type<BrandKit>().notNull(),
    profile: jsonb("profile").$type<BusinessProfile>().notNull(),
    settings: jsonb("settings").$type<BusinessSettings>().notNull(),
    onboarding: jsonb("onboarding").$type<OnboardingState>().notNull(),
    social: jsonb("social").$type<SocialState>().notNull(),
    /** Secret for the private calendar feed URL. */
    calendarToken: text("calendar_token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  // One business per account: the setup route relies on it.
  (t) => [uniqueIndex("businesses_owner_idx").on(t.ownerUserId)],
);

export const assets = pgTable(
  "assets",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    /** Set for photos a customer attached to a quote request. */
    leadId: text("lead_id"),
    /** Random key from the quote form: photos uploaded before the request exists are claimed with it on submit. */
    draftKey: text("draft_key"),
    kind: text("kind").$type<AssetKind>().notNull(),
    /** public: served to anyone who knows the id. private: owner only. */
    visibility: text("visibility").$type<"public" | "private">().notNull().default("private"),
    storageKey: text("storage_key").notNull(),
    thumbKey: text("thumb_key"),
    mime: text("mime").notNull(),
    bytes: integer("bytes").notNull().default(0),
    width: integer("width"),
    height: integer("height"),
    durationMs: integer("duration_ms"),
    sha256: text("sha256"),
    originalName: text("original_name"),
    analysis: jsonb("analysis").$type<PhotoAnalysis | null>(),
    sort: integer("sort").notNull().default(0),
    archivedAt: ts("archived_at"),
    createdAt: createdAt(),
  },
  (t) => [index("assets_business_kind_idx").on(t.businessId, t.kind), index("assets_lead_idx").on(t.leadId), index("assets_draft_idx").on(t.draftKey)],
);

export const services = pgTable(
  "services",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    unit: text("unit").$type<ServiceUnit>().notNull().default("job"),
    unitLabel: text("unit_label").notNull().default("per job"),
    priceLowCents: integer("price_low_cents").notNull(),
    priceHighCents: integer("price_high_cents").notNull(),
    minChargeCents: integer("min_charge_cents").notNull().default(0),
    defaultQty: doublePrecision("default_qty").notNull().default(1),
    durationHint: text("duration_hint").notNull().default(""),
    urgent: boolean("urgent").notNull().default(false),
    questions: jsonb("questions").$type<ServiceQuestion[]>().notNull().default([]),
    /** visit: customer books an on-site estimate. job: customer books the work itself. */
    bookingMode: text("booking_mode").$type<BookingKind>().notNull().default("visit"),
    active: boolean("active").notNull().default(true),
    sort: integer("sort").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("services_business_key_idx").on(t.businessId, t.key)],
);

// ───────────────────────────── Marketing ─────────────────────────────

export const campaigns = pgTable(
  "campaigns",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    status: text("status").$type<"planning" | "rendering" | "ready" | "failed">().notNull().default("planning"),
    /** Strategy notes produced with the plan (audience, angles) shown to the contractor. */
    brief: jsonb("brief").$type<{ audience: string; strategy: string; source: "ai" | "rules" } | null>(),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("campaigns_business_idx").on(t.businessId, t.createdAt)],
);

export const creatives = pgTable(
  "creatives",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    campaignId: text("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    kind: text("kind").$type<"image" | "video">().notNull(),
    status: text("status").$type<"queued" | "rendering" | "ready" | "failed">().notNull().default("queued"),
    spec: jsonb("spec").$type<CreativeSpec>().notNull(),
    copy: jsonb("copy").$type<CreativeCopy>().notNull(),
    /** Primary render (portrait image or the video). */
    assetId: text("asset_id"),
    thumbAssetId: text("thumb_asset_id"),
    /** Other aspect ratios rendered on demand: format -> asset id. */
    variants: jsonb("variants").$type<Partial<Record<CreativeFormat, string>>>().notNull().default({}),
    /** Bumped on every spec change so stale renders can be detected. */
    revision: integer("revision").notNull().default(1),
    renderedRevision: integer("rendered_revision").notNull().default(0),
    error: text("error"),
    approvedAt: ts("approved_at"),
    archivedAt: ts("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("creatives_business_idx").on(t.businessId, t.createdAt)],
);

export const posts = pgTable(
  "posts",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    creativeId: text("creative_id")
      .notNull()
      .references(() => creatives.id, { onDelete: "cascade" }),
    status: text("status").$type<PostStatus>().notNull().default("draft"),
    platforms: jsonb("platforms").$type<SocialPlatform[]>().notNull(),
    caption: text("caption").notNull().default(""),
    scheduledAt: ts("scheduled_at"),
    publishedAt: ts("published_at"),
    results: jsonb("results").$type<PlatformResult[]>().notNull().default([]),
    /** Post-level reason when nothing could be sent: no_connected_accounts, submit_rejected, stalled... */
    failureReason: text("failure_reason"),
    error: text("error"),
    /** Bumped when a scheduled post is cancelled and recreated; part of the provider correlation id. */
    revision: integer("revision").notNull().default(1),
    /** When the worker hands a scheduled post to the provider (a bounded time before it is due). */
    handoffAt: ts("handoff_at"),
    handoffState: text("handoff_state").$type<"none" | "submitting" | "accepted">().notNull().default("none"),
    finishedAt: ts("finished_at"),
    canceledAt: ts("canceled_at"),
    reconcileCount: integer("reconcile_count").notNull().default(0),
    /** True when no publishing key is configured and nothing was really posted. */
    simulated: boolean("simulated").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("posts_business_idx").on(t.businessId, t.createdAt), index("posts_status_idx").on(t.status, t.scheduledAt)],
);

/** One row per platform of a post: the provider reports, retries and fails per platform. */
export const postTargets = pgTable(
  "post_targets",
  {
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    platform: text("platform").$type<SocialPlatform>().notNull(),
    businessId: text("business_id").notNull(),
    status: text("status").$type<PostTargetStatus>().notNull().default("pending"),
    /** Rendition this platform is sent with. */
    mediaGroup: text("media_group").$type<PostMediaGroup>().notNull(),
    /** Tracked link placed in this platform's caption, comment or button. */
    linkCode: text("link_code"),
    requestId: text("request_id"),
    jobId: text("job_id"),
    platformPostId: text("platform_post_id"),
    postUrl: text("post_url"),
    publishedAt: ts("published_at"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    retryCount: integer("retry_count").notNull().default(0),
    nextRetryAt: ts("next_retry_at"),
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    /** Last raw provider result for this platform. Operator-only: may contain other tenants' names. */
    raw: jsonb("raw").$type<unknown>(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("post_targets_pk").on(t.postId, t.platform),
    index("post_targets_request_idx").on(t.requestId),
    index("post_targets_job_idx").on(t.jobId),
    index("post_targets_business_idx").on(t.businessId, t.platform, t.publishedAt),
  ],
);

/** Every submission or retry sent to the provider, so webhooks and status reads can be matched to a post. */
export const postAttempts = pgTable(
  "post_attempts",
  {
    id: text("id").primaryKey(),
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    businessId: text("business_id").notNull(),
    kind: text("kind").$type<"initial" | "retry" | "resubmit">().notNull().default("initial"),
    mediaGroup: text("media_group").$type<PostMediaGroup>().notNull(),
    /** Our correlation id sent as external_id: "<postId>:<revision>:<mediaGroup>". */
    externalId: text("external_id").notNull(),
    /** Reused on every resend of the same attempt so a lost response never duplicates a post. */
    idempotencyKey: text("idempotency_key").notNull(),
    requestId: text("request_id"),
    jobId: text("job_id"),
    platforms: jsonb("platforms").$type<SocialPlatform[]>().notNull(),
    httpStatus: integer("http_status"),
    response: jsonb("response").$type<unknown>(),
    createdAt: createdAt(),
  },
  (t) => [index("post_attempts_post_idx").on(t.postId), index("post_attempts_external_idx").on(t.externalId), index("post_attempts_request_idx").on(t.requestId), index("post_attempts_job_idx").on(t.jobId)],
);

/** Tracked short links: /l/<code> redirects to the quote page and records the click. */
export const links = pgTable(
  "links",
  {
    code: text("code").primaryKey(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    postId: text("post_id"),
    platform: text("platform"),
    label: text("label").notNull().default(""),
    clicks: integer("clicks").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("links_business_idx").on(t.businessId), index("links_post_idx").on(t.postId)],
);

// ───────────────────────────── Leads ─────────────────────────────

export const leads = pgTable(
  "leads",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    /** Capability token for the customer's estimate page: /e/<token>. */
    publicToken: text("public_token").notNull().unique(),
    status: text("status").$type<LeadStatus>().notNull().default("new"),
    name: text("name").notNull(),
    email: text("email").notNull(),
    phone: text("phone"),
    addressLine: text("address_line"),
    city: text("city"),
    region: text("region"),
    postalCode: text("postal_code"),
    serviceId: text("service_id"),
    serviceName: text("service_name").notNull(),
    answers: jsonb("answers").$type<LeadAnswer[]>().notNull().default([]),
    description: text("description").notNull().default(""),
    timing: text("timing").$type<LeadTiming>().notNull().default("flexible"),
    source: jsonb("source").$type<LeadSource>().notNull().default({}),
    /** Customer agreed to be contacted about this request. */
    consent: boolean("consent").notNull().default(false),
    /** Customer unsubscribed from follow-up email. */
    emailOptOut: boolean("email_opt_out").notNull().default(false),
    emergency: boolean("emergency").notNull().default(false),
    /** Exact consent sentence shown above the submit button, kept as proof. */
    consentText: text("consent_text").notNull().default(""),
    /** Good / better / best option the customer chose on the estimate, if any. */
    tierKey: text("tier_key"),
    /** When the contractor first opened or acted on the lead (response-time metric). */
    firstActionAt: ts("first_action_at"),
    /** Set when the follow-up sequence must not continue (booked, opted out, closed). */
    followUpStoppedAt: ts("follow_up_stopped_at"),
    followUpStopReason: text("follow_up_stop_reason"),
    /** Contractor's private notes. */
    notes: text("notes").notNull().default(""),
    /** Final job value recorded when marked won. */
    wonValueCents: integer("won_value_cents"),
    lostReason: text("lost_reason"),
    ipHash: text("ip_hash"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("leads_business_created_idx").on(t.businessId, t.createdAt),
    index("leads_business_status_idx").on(t.businessId, t.status),
    index("leads_email_idx").on(t.businessId, t.email),
    index("leads_email_created_idx").on(t.email, t.createdAt),
  ],
);

export const estimates = pgTable(
  "estimates",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    leadId: text("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    version: integer("version").notNull().default(1),
    status: text("status").$type<EstimateStatus>().notNull().default("draft"),
    lineItems: jsonb("line_items").$type<EstimateLineItem[]>().notNull().default([]),
    totalLowCents: integer("total_low_cents").notNull().default(0),
    totalHighCents: integer("total_high_cents").notNull().default(0),
    /** Friendly paragraph addressed to the customer. */
    summary: text("summary").notNull().default(""),
    /** "Based on": what the price assumes. */
    assumptions: jsonb("assumptions").$type<string[]>().notNull().default([]),
    /** "Included" in the price. */
    included: jsonb("included").$type<string[]>().notNull().default([]),
    /** "Can change the price": things only a visit can confirm. */
    exclusions: jsonb("exclusions").$type<string[]>().notNull().default([]),
    tiers: jsonb("tiers").$type<EstimateTier[]>().notNull().default([]),
    timeline: text("timeline").notNull().default(""),
    validUntil: ts("valid_until"),
    confidence: text("confidence").$type<"high" | "medium" | "low">().notNull().default("medium"),
    flags: jsonb("flags").$type<EstimateFlags>().notNull().default({ emergency: false, reviewReasons: [] }),
    /** ai: language model. rules: price-book maths only. manual: written by the contractor. */
    source: text("source").$type<"ai" | "rules" | "manual">().notNull().default("rules"),
    aiMeta: jsonb("ai_meta").$type<{ model?: string; inputTokens?: number; outputTokens?: number; note?: string } | null>(),
    sentAt: ts("sent_at"),
    /** First time the estimate was displayed to the customer on screen. */
    shownAt: ts("shown_at"),
    firstViewedAt: ts("first_viewed_at"),
    viewCount: integer("view_count").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("estimates_lead_idx").on(t.leadId, t.version), index("estimates_business_idx").on(t.businessId, t.createdAt)],
);

export const bookings = pgTable(
  "bookings",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    leadId: text("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    estimateId: text("estimate_id"),
    kind: text("kind").$type<BookingKind>().notNull().default("visit"),
    status: text("status").$type<BookingStatus>().notNull().default("confirmed"),
    startsAt: ts("starts_at").notNull(),
    endsAt: ts("ends_at").notNull(),
    /** Business time zone at booking time, so old bookings render correctly if it changes. */
    timezone: text("timezone").notNull(),
    address: text("address").notNull().default(""),
    phone: text("phone"),
    customerNote: text("customer_note").notNull().default(""),
    /** Capability token for the customer's reschedule / cancel page: /b/<token>. */
    manageToken: text("manage_token").notNull().unique(),
    canceledAt: ts("canceled_at"),
    cancelReason: text("cancel_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("bookings_business_start_idx").on(t.businessId, t.startsAt), index("bookings_lead_idx").on(t.leadId)],
);

// ───────────────────────────── Messaging ─────────────────────────────

export const emails = pgTable(
  "emails",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id"),
    leadId: text("lead_id"),
    /** Template name, e.g. "estimate_ready". */
    kind: text("kind").notNull(),
    toEmail: text("to_email").notNull(),
    fromEmail: text("from_email").notNull(),
    replyTo: text("reply_to"),
    subject: text("subject").notNull(),
    html: text("html").notNull(),
    text: text("text").notNull(),
    attachments: jsonb("attachments").$type<{ filename: string; contentType: string; contentBase64: string }[]>().notNull().default([]),
    headers: jsonb("headers").$type<Record<string, string>>().notNull().default({}),
    status: text("status").$type<"queued" | "sent" | "failed" | "skipped">().notNull().default("queued"),
    /** resend, smtp or log (stored only, nothing delivered). */
    provider: text("provider"),
    providerId: text("provider_id"),
    error: text("error"),
    /** Prevents the same automated email from being created twice. */
    dedupeKey: text("dedupe_key").unique(),
    createdAt: createdAt(),
    sentAt: ts("sent_at"),
  },
  (t) => [index("emails_lead_idx").on(t.leadId), index("emails_business_idx").on(t.businessId, t.createdAt)],
);

/**
 * Addresses that must not receive follow-up email. Scoped to one business
 * (an unsubscribe is from that sender); a null business blocks platform-wide
 * (hard bounces, spam complaints).
 */
export const emailSuppressions = pgTable(
  "email_suppressions",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id"),
    email: text("email").notNull(),
    reason: text("reason").$type<"unsubscribed" | "not_now" | "bounce" | "complaint">().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("email_suppressions_idx").on(t.businessId, t.email)],
);

// ───────────────────────────── Infrastructure ─────────────────────────────

export const jobs = pgTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").$type<"queued" | "running" | "succeeded" | "failed">().notNull().default("queued"),
    /** Lower runs first. */
    priority: integer("priority").notNull().default(100),
    runAt: ts("run_at").notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    lockedBy: text("locked_by"),
    lockedUntil: ts("locked_until"),
    lastError: text("last_error"),
    result: jsonb("result").$type<Record<string, unknown> | null>(),
    progress: jsonb("progress").$type<{ pct: number; note?: string } | null>(),
    /** At most one queued/running job may hold a given key. */
    dedupeKey: text("dedupe_key"),
    businessId: text("business_id"),
    createdAt: createdAt(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
  },
  (t) => [
    index("jobs_ready_idx").on(t.status, t.priority, t.runAt),
    index("jobs_business_idx").on(t.businessId, t.type, t.createdAt),
    // At most one pending job per dedupe key; finished jobs do not block new ones.
    uniqueIndex("jobs_dedupe_active_idx")
      .on(t.dedupeKey)
      .where(sql`status in ('queued', 'running')`),
  ],
);

export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    businessId: text("business_id").notNull(),
    type: text("type").$type<EventType>().notNull(),
    leadId: text("lead_id"),
    /** Anonymous per-browser id, never tied to personal data. */
    visitorId: text("visitor_id"),
    linkCode: text("link_code"),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("events_business_idx").on(t.businessId, t.type, t.createdAt), index("events_link_idx").on(t.linkCode)],
);

/** Database-backed file storage: the zero-setup default when no object storage is configured. */
export const blobs = pgTable("blobs", {
  key: text("key").primaryKey(),
  data: bytea("data").notNull(),
  contentType: text("content_type").notNull(),
  size: integer("size").notNull(),
  createdAt: createdAt(),
});

export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull(),
    /** Provider's own event/request id when present, for idempotency. */
    externalId: text("external_id"),
    payload: jsonb("payload").$type<unknown>().notNull(),
    receivedAt: ts("received_at").notNull().defaultNow(),
    processedAt: ts("processed_at"),
    error: text("error"),
  },
  (t) => [uniqueIndex("webhook_events_external_idx").on(t.provider, t.externalId)],
);

export type User = typeof users.$inferSelect;
export type Business = typeof businesses.$inferSelect;
export type Asset = typeof assets.$inferSelect;
export type Service = typeof services.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type Creative = typeof creatives.$inferSelect;
export type Post = typeof posts.$inferSelect;
export type PostTarget = typeof postTargets.$inferSelect;
export type PostAttempt = typeof postAttempts.$inferSelect;
export type Link = typeof links.$inferSelect;
export type Lead = typeof leads.$inferSelect;
export type Estimate = typeof estimates.$inferSelect;
export type Booking = typeof bookings.$inferSelect;
export type Email = typeof emails.$inferSelect;
export type Job = typeof jobs.$inferSelect;
