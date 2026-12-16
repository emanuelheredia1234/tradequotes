import "server-only";
import type { RequestFailure, RetryClass } from "./types";

/**
 * Error model for the publishing provider.
 *
 * The provider's contract is: branch on `error_code`, never on message text
 * (codes are stable, wording changes). Where a request-level rejection has no
 * code, the HTTP status and the *shape* of the body decide. Nothing in this
 * file reads a message.
 */

const FAILURE_CLASS: Record<RequestFailure, RetryClass> = {
  unauthorized: "operator",
  forbidden: "operator",
  account_not_found: "operator",
  profile_not_found: "operator",
  circuit_open: "operator",
  plan_required: "plan",
  profile_limit: "plan",
  profile_blocked: "plan",
  monthly_limit: "plan",
  scheduled_posts_limit: "plan",
  no_connected_platforms: "reconnect",
  platform_reauth: "reconnect",
  invalid_request: "fix_content",
  retry_media_expired: "fix_content",
  idempotency_in_flight: "retry_later",
  daily_platform_cap: "retry_later",
  rate_limited: "retry_later",
  server: "retry_later",
  network: "retry_later",
  job_not_finished: "retry_later",
  not_found: "unknown",
  conflict: "unknown",
  too_late: "unknown",
  nothing_to_retry: "unknown",
  bad_response: "unknown",
  unknown: "unknown",
};

export interface UploadPostErrorInit {
  operation: string;
  httpStatus: number;
  errorCode: string | null;
  failure: RequestFailure;
  /** When the provider said calls may resume (rate limit reset, circuit close). */
  retryAt?: Date | null;
  /** Platform named by a daily-cap rejection. */
  platform?: string | null;
  /** Response body with account-wide fields removed. Operator-only. */
  body?: Record<string, unknown> | null;
  cause?: unknown;
}

/**
 * A request the provider refused or that never completed.
 * `message` is written by us from the status and code alone, so it is safe to
 * log and to store; the provider's own wording stays in `body`.
 */
export class UploadPostError extends Error {
  readonly operation: string;
  /** 0 when no response was received. */
  readonly httpStatus: number;
  readonly errorCode: string | null;
  readonly failure: RequestFailure;
  readonly retryClass: RetryClass;
  readonly retryAt: Date | null;
  readonly platform: string | null;
  readonly body: Record<string, unknown> | null;

  constructor(init: UploadPostErrorInit) {
    const where = init.httpStatus ? `HTTP ${init.httpStatus}` : "no response";
    super(`Publishing provider: ${init.operation} failed (${where}, ${init.errorCode ?? init.failure})`, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "UploadPostError";
    this.operation = init.operation;
    this.httpStatus = init.httpStatus;
    this.errorCode = init.errorCode;
    this.failure = init.failure;
    this.retryClass = FAILURE_CLASS[init.failure];
    this.retryAt = init.retryAt ?? null;
    this.platform = init.platform ?? null;
    this.body = init.body ?? null;
  }
}

export function isUploadPostError(err: unknown): err is UploadPostError {
  return err instanceof UploadPostError;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The code of a request-level error, under any of the names the provider uses for it. */
export function requestErrorCode(body: Record<string, unknown>): string | null {
  for (const key of ["error_code", "code", "reason", "error_type"] as const) {
    const value = body[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

const CODE_FAILURES: Record<string, RequestFailure> = {
  api_key_ip_not_allowed: "forbidden",
  TEAM_SEAT_SUSPENDED: "forbidden",
  READONLY_CALENDAR: "forbidden",
  plan_required: "plan_required",
  PROFILE_LIMIT_REACHED: "profile_limit",
  PROFILE_BLOCKED: "profile_blocked",
  PROFILE_NOT_FOUND: "profile_not_found",
  profile_not_found: "profile_not_found",
  IDEMPOTENCY_KEY_IN_USE: "idempotency_in_flight",
  SCHEDULED_POSTS_LIMIT: "scheduled_posts_limit",
  scheduled_post_in_progress: "too_late",
  nothing_to_retry: "nothing_to_retry",
  job_not_finished: "job_not_finished",
  retry_media_expired: "retry_media_expired",
  // Codes of the destination endpoints: the platform token is the problem, not our API key.
  facebook_reconnect_required: "platform_reauth",
  facebook_reauth_required: "platform_reauth",
  facebook_permission_denied: "platform_reauth",
  google_business_reconnect_required: "platform_reauth",
  google_business_permission_denied: "platform_reauth",
  linkedin_reauth_required: "platform_reauth",
  instagram_reauth_required: "platform_reauth",
  threads_reconnect_required: "platform_reauth",
};

export interface RequestErrorContext {
  /** Platforms of an upload call. A 403 without a code on a TikTok upload is the documented shape of "TikTok needs a paid plan". */
  platforms?: readonly string[];
}

/** Maps a non-2xx answer to our failure vocabulary. */
export function classifyRequestFailure(httpStatus: number, body: Record<string, unknown>, ctx: RequestErrorContext = {}): RequestFailure {
  const code = requestErrorCode(body);
  if (code && CODE_FAILURES[code]) return CODE_FAILURES[code];
  switch (httpStatus) {
    case 400:
    case 422:
      // "None of the requested platforms are valid" has no code; its body carries a per-platform map.
      return isRecord(body.invalid_platforms) ? "no_connected_platforms" : "invalid_request";
    case 401:
      // The API-key rejection carries no code. A coded 401 comes from a platform read and means that platform's token.
      return code ? "platform_reauth" : "unauthorized";
    case 403:
      if (!code && ctx.platforms?.includes("tiktok")) return "plan_required";
      return "forbidden";
    case 404:
      // On an upload an uncoded 404 is "User not found": the account behind our API key, not a profile.
      return !code && ctx.platforms ? "account_not_found" : "not_found";
    case 409:
      return "conflict";
    case 429:
      // Four meanings share this status; only one has a code, the others differ by body shape.
      if (typeof body.cap === "number" && typeof body.used_last_24h === "number") return "daily_platform_cap";
      if (isRecord(body.usage)) return "monthly_limit";
      return "rate_limited";
    default:
      return httpStatus >= 500 ? "server" : "unknown";
  }
}

/**
 * Per-platform failure codes of the provider's "Why an upload failed" table.
 * A code missing here is new to us and is never retried on a guess.
 */
const RESULT_CLASS: Record<string, RetryClass> = {
  platform_unavailable: "retry_later",
  platform_rate_limited: "retry_later",
  platform_integration_paused: "retry_later",
  pinterest_processing_timeout: "retry_later",
  tiktok_publish_failed: "retry_later",
  media_download_failed: "retry_later",
  unknown_error: "retry_later",

  daily_cap_reached: "retry_later",
  instagram_publishing_limit_reached: "retry_later",
  youtube_api_quota_exceeded: "retry_later",
  youtube_channel_daily_limit: "retry_later",
  reached_active_user_cap: "retry_later",
  x_daily_budget_reached: "retry_later",
  cost_cap_reached: "retry_later",
  account_restricted: "retry_later",

  account_reauth_required: "reconnect",
  account_permission_denied: "reconnect",
  account_checkpoint_required: "reconnect",
  config_target_missing: "reconnect",
  profile_platform_mapping_invalid: "reconnect",
  pinterest_secret_board: "reconnect",

  content_duplicate: "fix_content",
  content_rejected: "fix_content",
  media_invalid_format: "fix_content",
  invalid_video_file: "fix_content",
  tiktok_media_rejected: "fix_content",
  MEDIA_LIMITS: "fix_content",
  threads_invalid_field: "fix_content",
  tiktok_privacy_unavailable: "fix_content",
  bluesky_invalid_parameter: "fix_content",

  monthly_limit_reached: "plan",
  profile_blocked_by_plan: "plan",

  profile_not_found: "operator",
  account_blocked: "operator",
  account_pending_deletion: "operator",

  // The post may be live: never send it again without a person checking the account.
  upload_interrupted: "check_account",
  x_unknown_outcome: "check_account",
  google_result_unknown: "check_account",
};

/** Restrictions only the account owner can lift; the others clear by themselves. */
const OWNER_RESTRICTIONS = new Set(["identity_confirmation", "permission_denied", "spam_risk_user_banned_from_posting"]);

/** Quota codes keep their deferral even when the provider says "not retryable right now". */
const QUOTA_CODES = new Set([
  "daily_cap_reached",
  "instagram_publishing_limit_reached",
  "youtube_api_quota_exceeded",
  "youtube_channel_daily_limit",
  "reached_active_user_cap",
  "x_daily_budget_reached",
  "cost_cap_reached",
  "account_restricted",
]);

export function isQuotaCode(code: string | null): boolean {
  return code !== null && QUOTA_CODES.has(code);
}

/** Class of a failed platform result. */
export function classifyResultFailure(input: { errorCode: string | null; restrictionReason: string | null; retryable: boolean | null }): RetryClass {
  const { errorCode, restrictionReason, retryable } = input;
  if (errorCode === "account_restricted" && restrictionReason && OWNER_RESTRICTIONS.has(restrictionReason)) return "reconnect";
  const known = errorCode ? RESULT_CLASS[errorCode] : undefined;
  if (!known) return retryable === true ? "retry_later" : "unknown";
  // "Not retryable" on a transient code means the provider knows better; quota codes stay deferrable.
  if (known === "retry_later" && retryable === false && !isQuotaCode(errorCode)) return "unknown";
  return known;
}

/** Codes that mean the stored connection is dead and the dashboard should ask for a reconnect. */
const DEAD_CONNECTION_CODES = new Set(["account_reauth_required", "account_permission_denied", "account_checkpoint_required"]);

export function isDeadConnectionCode(code: string | null): boolean {
  return code !== null && DEAD_CONNECTION_CODES.has(code);
}

/** Codes after which our copy of the connected accounts or destinations is stale and should be read again. */
const STALE_ACCOUNT_CODES = new Set(["profile_platform_mapping_invalid", "config_target_missing", "pinterest_secret_board"]);

export function isStaleAccountCode(code: string | null): boolean {
  return code !== null && STALE_ACCOUNT_CODES.has(code);
}
