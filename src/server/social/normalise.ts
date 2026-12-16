import "server-only";
import { classifyResultFailure } from "./errors";
import type {
  Destination,
  DestinationList,
  NormalisedProfile,
  NormalisedResult,
  NormalisedStatus,
  PlanTier,
  ProfileAccount,
  ProviderAccount,
  ResultState,
  RetryOutcome,
  StatusPhase,
  SubmitOutcome,
} from "./types";

/**
 * Defensive parsers for the provider's JSON. The same per-platform outcome
 * arrives in four shapes with different field names, enums in the published
 * schema lag behind the documentation, and examples disagree with each other,
 * so nothing here trusts a field to exist or to have a type.
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  // Ids are sometimes numeric in practice even where the schema says string.
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function bool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : [];
}

function httpUrl(value: unknown): string | null {
  const text = str(value);
  // TikTok drafts report a sentence ("Video sent to Inbox (No Public URL)") in the URL field.
  return text && /^https?:\/\/\S+$/i.test(text) ? text : null;
}

/** Dates arrive as ISO with or without a zone, or as RFC 1123. Zone-less values are UTC by the provider's convention. */
export function parseDate(value: unknown): Date | null {
  const text = str(value);
  if (!text) return null;
  const zoneless = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text);
  const date = new Date(zoneless ? text + "Z" : text);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Keys that describe the whole provider account rather than one tenant:
 * `available_profiles` lists every contractor's profile, `user_email` and
 * `email` are the operator's, and `feedback` is a prompt aimed at automated
 * clients. They are removed before a body is stored or attached to an error.
 */
const ACCOUNT_WIDE_KEYS = new Set(["feedback", "available_profiles", "user_email", "email", "next_step"]);

export function sanitise(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (ACCOUNT_WIDE_KEYS.has(key)) continue;
    out[key] = isRecord(inner) ? sanitise(inner) : Array.isArray(inner) ? inner.map((item) => (isRecord(item) ? sanitise(item) : item)) : inner;
  }
  return out;
}

function postIdOf(entry: Record<string, unknown>): string | null {
  const direct = entry.platform_post_id;
  if (Array.isArray(direct)) return str(direct[0]);
  return str(direct) ?? str(entry.post_id) ?? str(entry.publish_id) ?? str(entry.video_id) ?? str(entry.container_id);
}

/**
 * One platform entry from any of the four result shapes.
 * `final` says whether the enclosing request has ended: before that, a bare
 * `success: true` is not proof of a live post (the documented in-progress
 * example shows `success: true` next to the message "Queued"), so it only
 * counts when it comes with a URL or an id.
 */
export function normaliseResult(platform: string, value: unknown, opts: { final: boolean } = { final: true }): NormalisedResult {
  const entry = isRecord(value) ? value : {};
  const success = bool(entry.success);
  const stage = str(entry.status)?.toLowerCase() ?? null;
  const skipped = entry.skipped === true || stage === "skipped";
  const inbox = entry.fallback_to_inbox === true;
  const postUrl = httpUrl(entry.post_url) ?? httpUrl(entry.url);
  const postId = postIdOf(entry);
  const errorCode = str(entry.error_code);
  const restrictionReason = str(entry.restriction_reason);
  const retryable = bool(entry.retryable);

  let state: ResultState;
  if (skipped) state = "skipped";
  // "retryable" on one platform means the provider retries it by itself: only final once the whole request has ended.
  else if (stage === "queued" || stage === "processing" || (stage === "retryable" && !opts.final)) state = "pending";
  else if (success === true) state = inbox ? "inbox" : opts.final || postUrl !== null || postId !== null ? "published" : "pending";
  else if (success === false) state = "failed";
  else state = "pending";

  const retried = isRecord(entry.retried_in) ? entry.retried_in : null;
  const retriedRequest = retried ? str(retried.request_id) : null;

  return {
    platform: platform.trim().toLowerCase(),
    state,
    postUrl,
    postId,
    errorCode,
    errorText: state === "failed" || state === "skipped" ? (str(entry.error) ?? str(entry.error_message) ?? str(entry.message)) : null,
    retryClass: state === "failed" ? classifyResultFailure({ errorCode, restrictionReason, retryable }) : state === "skipped" ? "reconnect" : null,
    failureStage: str(entry.failure_stage),
    restrictionReason,
    restrictedUntil: parseDate(entry.restricted_until),
    retryable,
    warnings: strings(entry.warnings),
    retriedIn: retried && retriedRequest ? { requestId: retriedRequest, success: retried.success === true, postUrl: httpUrl(retried.post_url) } : null,
    publishedAt: state === "published" ? parseDate(entry.upload_timestamp) : null,
    simulated: false,
    raw: sanitise(entry),
  };
}

/** `results` as an object keyed by platform (synchronous answer) or as an array of entries naming their platform (status, history). */
export function normaliseResults(value: unknown, opts: { final: boolean } = { final: true }): NormalisedResult[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => {
      const platform = isRecord(entry) ? str(entry.platform) : null;
      return platform ? [normaliseResult(platform, entry, opts)] : [];
    });
  }
  if (isRecord(value)) return Object.entries(value).map(([platform, entry]) => normaliseResult(platform, entry, opts));
  return [];
}

/** A webhook delivery carries one platform: `platform` at the top and the outcome under `result`. */
export function normaliseWebhookResult(payload: unknown): NormalisedResult | null {
  if (!isRecord(payload)) return null;
  const platform = str(payload.platform);
  if (!platform) return null;
  const result = isRecord(payload.result) ? payload.result : {};
  // The code's position in the payload is not documented; accept it on either level.
  return normaliseResult(platform, { ...result, error_code: result.error_code ?? payload.error_code });
}

const DONE_STATUSES = new Set(["completed", "failed", "retryable"]);
const APPROVAL_STATUSES = new Set(["pending_approval", "draft", "approving", "rejected", "withdrawn", "expired"]);

function phaseOf(status: string, httpStatus: number): StatusPhase {
  if (httpStatus === 404 || status === "not_found") return "not_found";
  if (DONE_STATUSES.has(status)) return "done";
  if (status === "pending") return "pending";
  if (APPROVAL_STATUSES.has(status)) return "approval";
  // "queued", "processing", "in_progress" and any word added later: still going.
  // The reader keeps polling until its own ceiling instead of guessing an outcome.
  return "running";
}

export function normaliseStatus(httpStatus: number, value: unknown): NormalisedStatus {
  const body = isRecord(value) ? value : {};
  const status = (str(body.status) ?? (httpStatus === 404 ? "not_found" : "unknown")).toLowerCase();
  const phase = phaseOf(status, httpStatus);
  const final = { final: phase === "done" };
  const retries = Array.isArray(body.retries) ? body.retries : [];
  return {
    phase,
    status,
    requestId: str(body.request_id),
    jobId: str(body.job_id),
    externalId: str(body.external_id),
    completed: num(body.completed),
    total: num(body.total),
    results: normaliseResults(body.results, final),
    retries: retries.flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const requestId = str(entry.request_id);
      if (!requestId) return [];
      return [{ requestId, retryOfRequestId: str(entry.retry_of_request_id), results: normaliseResults(entry.results) }];
    }),
  };
}

/** Answer of an upload endpoint with a 2xx status. Returns null when the body matches none of the documented shapes. */
export function normaliseSubmit(httpStatus: number, value: unknown): SubmitOutcome | null {
  const body = isRecord(value) ? value : {};
  const raw = sanitise(body);
  const requestId = str(body.request_id);
  const jobId = str(body.job_id);
  if (body.pending_approval === true || str(body.approval_status) !== null) return { kind: "pending_approval", httpStatus, raw };
  if (jobId) return { kind: "scheduled", httpStatus, jobId, requestId, scheduledFor: parseDate(body.scheduled_date), raw };
  if (isRecord(body.results) || Array.isArray(body.results)) return { kind: "finished", httpStatus, requestId, results: normaliseResults(body.results), raw };
  if (requestId) return { kind: "accepted", httpStatus, requestId, raw };
  return null;
}

export function normaliseRetry(value: unknown): Extract<RetryOutcome, { kind: "retried" }> | null {
  const body = isRecord(value) ? value : {};
  const requestId = str(body.request_id);
  if (!requestId) return null;
  return { kind: "retried", requestId, jobId: str(body.job_id), retriedPlatforms: strings(body.retried_platforms).map((p) => p.toLowerCase()), raw: sanitise(body) };
}

export function normalisePublishedIn(value: unknown): Record<string, string> {
  const body = isRecord(value) ? value : {};
  const map = isRecord(body.published_in) ? body.published_in : {};
  const out: Record<string, string> = {};
  for (const [platform, requestId] of Object.entries(map)) {
    const id = str(requestId);
    if (id) out[platform.toLowerCase()] = id;
  }
  return out;
}

/**
 * `social_accounts[platform]` is an object when connected, a non-empty string
 * for connections made with manual credentials, and "" / null / absent when
 * nothing is connected.
 */
function normaliseAccount(platform: string, value: unknown): ProfileAccount | null {
  if (typeof value === "string") {
    return value.trim() ? { platform, accountId: null, handle: null, displayName: null, avatarUrl: null, reauthRequired: false, capabilities: [] } : null;
  }
  if (!isRecord(value)) return null;
  return {
    platform,
    accountId: str(value.username),
    handle: str(value.handle),
    displayName: str(value.display_name),
    avatarUrl: httpUrl(value.social_images),
    reauthRequired: value.reauth_required === true,
    capabilities: strings(value.capabilities),
  };
}

export function normaliseProfile(value: unknown): NormalisedProfile | null {
  const body = isRecord(value) ? value : {};
  const profile = isRecord(body.profile) ? body.profile : null;
  const username = profile ? str(profile.username) : null;
  if (!profile || !username) return null;
  const accounts = isRecord(profile.social_accounts) ? profile.social_accounts : {};
  return {
    username,
    accounts: Object.entries(accounts).flatMap(([platform, account]) => {
      const parsed = normaliseAccount(platform.toLowerCase(), account);
      return parsed ? [parsed] : [];
    }),
  };
}

/**
 * Pages, boards and locations. Two generations of field names exist for
 * Facebook Pages (`id`/`name` and `page_id`/`page_name`); Google locations use
 * `name` as the identifier and `title` as the label.
 */
export function normaliseDestinations(value: unknown, kind: "pages" | "boards" | "locations"): DestinationList {
  const body = isRecord(value) ? value : {};
  const list = Array.isArray(body[kind]) ? (body[kind] as unknown[]) : [];
  const options: Destination[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = kind === "locations" ? str(item.name) : (str(item.id) ?? str(item.page_id));
    if (!id || options.some((o) => o.id === id)) continue;
    const name = kind === "locations" ? str(item.title) : (str(item.name) ?? str(item.page_name));
    options.push({ id, name: name ?? id, pictureUrl: httpUrl(item.picture) });
  }
  const selectedId = kind === "locations" ? str(body.selected_location_id) : str(body.selected_page_id);
  return { options, selectedId };
}

const TIERS: Record<string, PlanTier> = {
  default: "free",
  free: "free",
  basic: "basic",
  professional: "professional",
  advanced: "advanced",
  business: "business",
};

export function normaliseAccountInfo(value: unknown): ProviderAccount {
  const body = isRecord(value) ? value : {};
  const plan = str(body.plan);
  const usage = isRecord(body.api_usage) ? body.api_usage : null;
  return {
    email: str(body.email),
    plan,
    tier: (plan && TIERS[plan.toLowerCase()]) || "unknown",
    usage: usage
      ? {
          used: num(usage.used) ?? num(usage.count),
          limit: num(usage.limit),
          remaining: num(usage.remaining),
          unlimited: usage.unlimited === true,
          resetsAt: parseDate(usage.resets_at),
        }
      : null,
    simulated: false,
  };
}
