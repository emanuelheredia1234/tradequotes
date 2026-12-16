import "server-only";
import { logger } from "../log";
import { UploadPostError, classifyRequestFailure, requestErrorCode } from "./errors";
import {
  isRecord,
  normaliseAccountInfo,
  normaliseDestinations,
  normaliseProfile,
  normalisePublishedIn,
  normaliseRetry,
  normaliseStatus,
  normaliseSubmit,
  sanitise,
} from "./normalise";
import type {
  CancelOutcome,
  ConnectUrlInput,
  DestinationList,
  MediaFile,
  RequestFailure,
  RetryOutcome,
  SocialClient,
  SubmitOutcome,
  UploadPhotosInput,
  UploadRef,
  UploadVideoInput,
} from "./types";

export * from "./normalise";
export * from "./errors";
export type * from "./types";

const log = logger("social");

/**
 * Typed REST client for the Upload-Post API (https://api.upload-post.com/api).
 *
 * Rules that shape it:
 * - Every upload is asynchronous and carries our own request id, which is also
 *   the Idempotency-Key: after a timeout the same request can be sent again
 *   without posting twice.
 * - Media travels as bytes. Our storage may be private, so a URL the provider
 *   could fetch is not guaranteed to exist.
 * - The API key belongs to the whole platform. Repeated 401s would get our IP
 *   blocked for every contractor (10 failures -> 5 minutes), so the client
 *   stops calling long before that.
 * - Nothing here logs the key, a connect URL or a response body: bodies can
 *   list other tenants' profiles.
 */

export interface UploadPostClientOptions {
  apiKey: string;
  baseUrl: string;
  /** Injected in tests. */
  fetch?: typeof fetch;
  now?: () => number;
}

/** Consecutive API-key rejections before the client stops calling. Far below the provider's own limit of 10. */
export const AUTH_FAILURE_LIMIT = 3;
/** How long the client stays silent after that: the length of the provider's IP block. */
export const CIRCUIT_OPEN_MS = 5 * 60_000;
/** Longest we believe a rate-limit reset header; the provider's windows are 1 and 10 minutes. */
const MAX_RATE_LIMIT_WAIT_MS = 10 * 60_000;
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;

const TIMEOUT_MS = { read: 30_000, photos: 2 * 60_000, video: 15 * 60_000 } as const;

/** Set by the client itself on every upload; a caller-supplied value must never override them. */
const RESERVED_FIELDS = new Set(["user", "platform[]", "photos[]", "video", "cover_image", "async_upload", "request_id", "external_id", "scheduled_date", "timezone", "add_to_queue"]);

interface Call {
  operation: string;
  method: "GET" | "POST" | "DELETE";
  path: string;
  query?: Record<string, string>;
  json?: Record<string, unknown>;
  form?: FormData;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Platforms of an upload, used to read an otherwise anonymous 403. */
  platforms?: readonly string[];
  /** Non-2xx statuses the caller treats as an answer rather than an error. */
  accept?: readonly number[];
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

/** `2026-12-20T15:30:00Z`: UTC, whole seconds, no `timezone` field, so the provider cannot read the wall clock in another zone. */
export function scheduledDateValue(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function filePart(file: MediaFile): Blob {
  // Buffers are Uint8Arrays over an ArrayBuffer; the cast only narrows the generic the Blob typings ask for.
  return new Blob([file.data as Uint8Array<ArrayBuffer>], { type: file.contentType });
}

/** Builds the multipart body shared by the photo and video endpoints. */
function uploadForm(input: UploadPhotosInput | UploadVideoInput): FormData {
  const form = new FormData();
  form.append("user", input.profile);
  for (const platform of input.platforms) form.append("platform[]", platform);
  if ("photos" in input) {
    for (const photo of input.photos) form.append("photos[]", filePart(photo), photo.filename);
  } else {
    form.append("video", filePart(input.video), input.video.filename);
    if (input.cover) form.append("cover_image", filePart(input.cover), input.cover.filename);
  }
  for (const [name, value] of Object.entries(input.fields)) {
    if (value !== "" && !RESERVED_FIELDS.has(name)) form.append(name, value);
  }
  for (const [name, values] of Object.entries(input.lists ?? {})) {
    if (RESERVED_FIELDS.has(name)) continue;
    for (const value of values) form.append(name, value);
  }
  // Synchronous uploads switch to background after 59 s anyway; asking for it up front gives one response shape.
  form.append("async_upload", "true");
  form.append("request_id", input.requestId);
  form.append("external_id", input.externalId);
  if (input.scheduledAt) form.append("scheduled_date", scheduledDateValue(input.scheduledAt));
  return form;
}

export function createUploadPostClient(options: UploadPostClientOptions): SocialClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  // A key pasted with a trailing newline would be rejected on every call and trip the circuit breaker.
  const apiKey = options.apiKey.trim();
  const now = options.now ?? Date.now;
  const guard = { authFailures: 0, circuitUntil: 0, rateLimitedUntil: 0 };

  function fail(call: Call, init: { httpStatus: number; failure: RequestFailure; body?: Record<string, unknown>; retryAt?: Date | null; cause?: unknown }): UploadPostError {
    const body = init.body ? sanitise(init.body) : null;
    const platform = init.failure === "daily_platform_cap" && typeof init.body?.platform === "string" ? init.body.platform.toLowerCase() : null;
    return new UploadPostError({
      operation: call.operation,
      httpStatus: init.httpStatus,
      errorCode: init.body ? requestErrorCode(init.body) : null,
      failure: init.failure,
      retryAt: init.retryAt ?? null,
      platform,
      body,
      cause: init.cause,
    });
  }

  /** When the provider's rate-limit window reopens, from the X-RateLimit-Reset header (Unix seconds). */
  function resetTime(headers: Headers): number {
    const seconds = Number(headers.get("x-ratelimit-reset"));
    const at = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : now() + DEFAULT_RATE_LIMIT_WAIT_MS;
    return Math.min(Math.max(at, now() + 1000), now() + MAX_RATE_LIMIT_WAIT_MS);
  }

  async function send(call: Call): Promise<Reply> {
    if (now() < guard.circuitUntil) throw fail(call, { httpStatus: 0, failure: "circuit_open", retryAt: new Date(guard.circuitUntil) });
    if (now() < guard.rateLimitedUntil) throw fail(call, { httpStatus: 0, failure: "rate_limited", retryAt: new Date(guard.rateLimitedUntil) });

    const url = new URL(baseUrl + call.path);
    for (const [key, value] of Object.entries(call.query ?? {})) url.searchParams.set(key, value);
    const headers: Record<string, string> = { Authorization: `Apikey ${apiKey}`, Accept: "application/json", ...call.headers };
    // No Content-Type for multipart: fetch adds it with the boundary.
    if (call.json) headers["Content-Type"] = "application/json";

    let res: Response;
    let body: Record<string, unknown>;
    try {
      res = await (options.fetch ?? fetch)(url, {
        method: call.method,
        headers,
        body: call.form ?? (call.json ? JSON.stringify(call.json) : undefined),
        signal: AbortSignal.timeout(call.timeoutMs ?? TIMEOUT_MS.read),
        redirect: "error",
      });
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // Gateways answer timeouts with HTML; the status alone decides what happens next.
      }
      body = isRecord(parsed) ? parsed : {};
    } catch (cause) {
      // Timeout or connection failure: the request may have been received. Callers replay it with the same idempotency key.
      throw fail(call, { httpStatus: 0, failure: "network", cause });
    }

    if (res.ok) {
      guard.authFailures = 0;
      // The provider asks clients to stop at zero rather than run into the 429.
      if (res.headers.get("x-ratelimit-remaining") === "0") guard.rateLimitedUntil = resetTime(res.headers);
      return { status: res.status, body };
    }
    if (call.accept?.includes(res.status)) return { status: res.status, body };

    const failure = classifyRequestFailure(res.status, body, { platforms: call.platforms });
    let retryAt: Date | null = null;
    if (failure === "unauthorized" || requestErrorCode(body) === "api_key_ip_not_allowed") {
      guard.authFailures += 1;
      if (guard.authFailures >= AUTH_FAILURE_LIMIT) {
        guard.circuitUntil = now() + CIRCUIT_OPEN_MS;
        // One more rejection after the pause reopens it at once.
        guard.authFailures = AUTH_FAILURE_LIMIT - 1;
        retryAt = new Date(guard.circuitUntil);
        log.error("publishing API key rejected repeatedly; pausing all provider calls", { operation: call.operation, status: res.status });
      }
    } else if (failure === "rate_limited") {
      guard.rateLimitedUntil = resetTime(res.headers);
      retryAt = new Date(guard.rateLimitedUntil);
    }
    log.warn("provider request refused", { operation: call.operation, status: res.status, code: requestErrorCode(body) ?? failure });
    throw fail(call, { httpStatus: res.status, failure, body, retryAt });
  }

  async function upload(call: Call, input: UploadPhotosInput | UploadVideoInput): Promise<SubmitOutcome> {
    const reply = await send({
      ...call,
      form: uploadForm(input),
      headers: { "Idempotency-Key": input.requestId },
      platforms: input.platforms,
    });
    const outcome = normaliseSubmit(reply.status, reply.body);
    if (!outcome) throw fail(call, { httpStatus: reply.status, failure: "bad_response", body: reply.body });
    return outcome;
  }

  const refQuery = (ref: UploadRef): Record<string, string> => ("requestId" in ref ? { request_id: ref.requestId } : { job_id: ref.jobId });

  /** Destination lists answer 400 or 404 when the platform is not connected or has nothing to list: an empty list, not a failure. */
  async function destinations(operation: string, path: string, query: Record<string, string>, kind: "pages" | "boards" | "locations"): Promise<DestinationList> {
    const reply = await send({ operation, method: "GET", path, query, accept: [400, 404] });
    return reply.status === 200 ? normaliseDestinations(reply.body, kind) : { options: [], selectedId: null };
  }

  async function pin(operation: string, path: string, profile: string, field: string, id: string | null): Promise<void> {
    if (id === null) await send({ operation, method: "DELETE", path, json: { profile_username: profile }, accept: [404] });
    else await send({ operation, method: "POST", path, json: { profile_username: profile, [field]: id } });
  }

  return {
    simulated: false,

    uploadPhotos(input) {
      return upload({ operation: "upload photos", method: "POST", path: "/upload_photos", timeoutMs: TIMEOUT_MS.photos }, input);
    },

    uploadVideo(input) {
      return upload({ operation: "upload video", method: "POST", path: "/upload", timeoutMs: TIMEOUT_MS.video }, input);
    },

    async getStatus(ref) {
      const reply = await send({ operation: "read status", method: "GET", path: "/uploadposts/status", query: refQuery(ref), accept: [404] });
      return normaliseStatus(reply.status, reply.body);
    },

    async cancelScheduled(jobId): Promise<CancelOutcome> {
      const call: Call = { operation: "cancel scheduled post", method: "DELETE", path: `/uploadposts/schedule/${encodeURIComponent(jobId)}`, accept: [404, 409] };
      const reply = await send(call);
      if (reply.status === 404) return { kind: "not_found" };
      if (reply.status === 409) {
        // Being published, already run, or due within a minute: the provider changed nothing.
        if (requestErrorCode(reply.body) === "scheduled_post_in_progress") return { kind: "too_late" };
        throw fail(call, { httpStatus: 409, failure: "conflict", body: reply.body });
      }
      return { kind: "cancelled" };
    },

    async retryFailed(ref): Promise<RetryOutcome> {
      const call: Call = {
        operation: "retry failed platforms",
        method: "POST",
        path: "/uploadposts/posts/retry",
        json: "requestId" in ref ? { request_id: ref.requestId } : { job_id: ref.jobId },
        accept: [404, 409],
      };
      const reply = await send(call);
      const code = requestErrorCode(reply.body);
      if (reply.status === 404) return code === "retry_media_expired" ? { kind: "media_expired" } : { kind: "not_found" };
      if (reply.status === 409) {
        if (code === "nothing_to_retry") return { kind: "nothing_to_retry", publishedIn: normalisePublishedIn(reply.body) };
        if (code === "job_not_finished") return { kind: "job_not_finished" };
        throw fail(call, { httpStatus: 409, failure: "conflict", body: reply.body });
      }
      const retried = normaliseRetry(reply.body);
      if (!retried) throw fail(call, { httpStatus: reply.status, failure: "bad_response", body: reply.body });
      return retried;
    },

    async createProfile(username, displayName) {
      // 409 carries no code and means the name is taken on our own account: the profile exists.
      const reply = await send({
        operation: "create profile",
        method: "POST",
        path: "/uploadposts/users",
        json: { username, display_name: displayName.replace(/\s+/g, " ").trim().slice(0, 100) },
        accept: [409],
      });
      return { created: reply.status !== 409 };
    },

    async getProfile(username) {
      const reply = await send({ operation: "read profile", method: "GET", path: `/uploadposts/users/${encodeURIComponent(username)}`, accept: [404] });
      return reply.status === 404 ? null : normaliseProfile(reply.body);
    },

    async deleteProfile(username) {
      await send({ operation: "delete profile", method: "DELETE", path: "/uploadposts/users", json: { username }, accept: [404] });
    },

    async generateConnectUrl(input: ConnectUrlInput) {
      const call: Call = {
        operation: "create connect link",
        method: "POST",
        path: "/uploadposts/users/generate-jwt",
        // Settings left out of this call are cleared on the profile, so the full set goes every time.
        json: {
          username: input.profile,
          redirect_url: input.redirectUrl,
          ...(input.logoUrl ? { logo_image: input.logoUrl } : {}),
          connect_title: input.title,
          connect_description: input.description,
          redirect_button_text: input.buttonText,
          platforms: input.platforms,
          // The hosted calendar would let a contractor create and edit posts behind our back.
          show_calendar: false,
          // Stored on the profile until sent again; a read-only link would hide the connect buttons.
          readonly_calendar: false,
        },
      };
      const reply = await send(call);
      const url = typeof reply.body.access_url === "string" ? reply.body.access_url : "";
      if (!/^https:\/\//.test(url)) throw fail(call, { httpStatus: reply.status, failure: "bad_response" });
      return { url };
    },

    listFacebookPages(profile) {
      return destinations("list Facebook Pages", "/uploadposts/users/facebook-page", { profile_username: profile }, "pages");
    },

    pinFacebookPage(profile, pageId) {
      return pin("choose Facebook Page", "/uploadposts/users/facebook-page", profile, "facebook_page_id", pageId);
    },

    listLinkedinPages(profile) {
      return destinations("list LinkedIn Pages", "/uploadposts/users/linkedin-page", { profile_username: profile }, "pages");
    },

    pinLinkedinPage(profile, pageId) {
      return pin("choose LinkedIn Page", "/uploadposts/users/linkedin-page", profile, "linkedin_page_id", pageId);
    },

    listPinterestBoards(profile) {
      // Always name the profile: without it the provider answers with the first Pinterest account of the whole API key.
      return destinations("list Pinterest boards", "/uploadposts/pinterest/boards", { user: profile }, "boards");
    },

    listGoogleBusinessLocations(profile) {
      return destinations("list Google Business locations", "/uploadposts/users/google-business-location", { profile_username: profile }, "locations");
    },

    pinGoogleBusinessLocation(profile, locationId) {
      return pin("choose Google Business location", "/uploadposts/users/google-business-location", profile, "gbp_location_id", locationId);
    },

    async disconnectAccount(profile, platform) {
      // 404: the profile is gone or the platform was never connected. Either way nothing is connected afterwards.
      await send({ operation: "disconnect account", method: "DELETE", path: "/uploadposts/users/social", json: { profile_username: profile, social_platform: platform }, accept: [404] });
    },

    async me() {
      const reply = await send({ operation: "read account", method: "GET", path: "/uploadposts/me" });
      return normaliseAccountInfo(reply.body);
    },
  };
}
