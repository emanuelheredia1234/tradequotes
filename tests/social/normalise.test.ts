import { describe, expect, it } from "vitest";
import { classifyRequestFailure, classifyResultFailure } from "@/server/social/errors";
import { normaliseProfile, normaliseStatus, normaliseSubmit, normaliseWebhookResult } from "@/server/social/normalise";
import type { RequestFailure, RetryClass } from "@/server/social/types";

/** Bodies below are the provider's documented examples, verbatim. */

describe("upload answers", () => {
  it("synchronous 200 with results keyed by platform", () => {
    const outcome = normaliseSubmit(200, {
      success: true,
      results: {
        tiktok: { success: true, publish_id: "1234567890123456789", status: "PUBLISH_SUCCESS" },
        instagram: { success: true, container_id: "9876543210987654321" },
        linkedin: {
          success: false,
          error: "Your LinkedIn session has expired. Please reconnect your LinkedIn account. Go to Manage Users, remove the account, and connect it again.",
        },
      },
      usage: { count: 5, limit: 10, last_reset: "2023-10-27T10:00:00.000Z" },
    });
    expect(outcome?.kind).toBe("finished");
    if (outcome?.kind !== "finished") return;
    const byPlatform = Object.fromEntries(outcome.results.map((r) => [r.platform, r]));
    expect(byPlatform.tiktok).toMatchObject({ state: "published", postId: "1234567890123456789" });
    expect(byPlatform.instagram).toMatchObject({ state: "published", postId: "9876543210987654321" });
    // No code: never retried on a guess.
    expect(byPlatform.linkedin).toMatchObject({ state: "failed", errorCode: null, retryClass: "unknown" });
  });

  it("asynchronous 200 with our request id", () => {
    expect(normaliseSubmit(200, { success: true, message: "Upload initiated successfully in background.", request_id: "1a2b3c4d5e", total_platforms: 3 })).toEqual({
      kind: "accepted",
      httpStatus: 200,
      requestId: "1a2b3c4d5e",
      raw: { success: true, message: "Upload initiated successfully in background.", request_id: "1a2b3c4d5e", total_platforms: 3 },
    });
  });

  it("scheduled 202 with a job id", () => {
    expect(normaliseSubmit(202, { success: true, job_id: "scheduler_job_123", scheduled_date: "2025-09-22T10:00:00Z" })).toMatchObject({
      kind: "scheduled",
      jobId: "scheduler_job_123",
      requestId: null,
      scheduledFor: new Date("2025-09-22T10:00:00Z"),
    });
  });

  it("skipped platform in a synchronous answer", () => {
    const outcome = normaliseSubmit(200, {
      success: true,
      results: {
        instagram: { success: true, url: "https://instagram.com/p/..." },
        linkedin: {
          success: false,
          skipped: true,
          skip_reason: "profile_platform_not_configured",
          error: "Profile creator has no Linkedin account configured",
          error_code: "profile_platform_mapping_invalid",
          failure_stage: "profile_platform_validation",
        },
      },
    });
    if (outcome?.kind !== "finished") throw new Error("expected finished");
    expect(outcome.results.map((r) => [r.platform, r.state, r.retryClass])).toEqual([
      ["instagram", "published", null],
      ["linkedin", "skipped", "reconnect"],
    ]);
    expect(outcome.results[0].postUrl).toBe("https://instagram.com/p/...");
  });

  it("an unrecognisable body is not mistaken for success", () => {
    expect(normaliseSubmit(200, { success: true })).toBeNull();
    expect(normaliseSubmit(200, "oops")).toBeNull();
  });
});

describe("status reads", () => {
  it("in progress: a queued entry is not yet a published post", () => {
    const status = normaliseStatus(200, {
      request_id: "7b2c2f5e-1234-4a6f-9f1d-a1b2c3d4e5f6",
      external_id: "clip-4821",
      status: "in_progress",
      completed: 1,
      total: 2,
      results: [{ platform: "x", success: true, message: "Queued", upload_timestamp: "2025-01-01T12:34:56Z" }],
      last_update: "2025-01-01T12:34:56Z",
    });
    expect(status).toMatchObject({ phase: "running", status: "in_progress", externalId: "clip-4821", completed: 1, total: 2 });
    expect(status.results[0]).toMatchObject({ platform: "x", state: "pending" });
  });

  it("scheduled job completed", () => {
    const status = normaliseStatus(200, {
      job_id: "job_abc123xyz",
      status: "completed",
      completed: 2,
      total: 2,
      results: [
        { platform: "x", success: true, message: "Published", upload_timestamp: "2025-01-15T14:00:00Z" },
        { platform: "linkedin", success: true, message: "Published", upload_timestamp: "2025-01-15T14:00:05Z" },
      ],
      last_update: "2025-01-15T14:00:05Z",
    });
    expect(status.phase).toBe("done");
    expect(status.jobId).toBe("job_abc123xyz");
    expect(status.results.map((r) => [r.platform, r.state, r.publishedAt?.toISOString()])).toEqual([
      ["x", "published", "2025-01-15T14:00:00.000Z"],
      ["linkedin", "published", "2025-01-15T14:00:05.000Z"],
    ]);
  });

  it("failed with no results, and not found", () => {
    expect(
      normaliseStatus(200, { request_id: "ae8e8d98-dead-40bd-a206-8bacc9efea84", status: "failed", message: "Upload appears to have failed (no activity for over 1 hour)", completed: 0, total: 1, results: [] }),
    ).toMatchObject({ phase: "done", status: "failed", results: [] });
    expect(normaliseStatus(404, { request_id: "nonexistent-id", status: "not_found", message: "No upload request found with this ID" }).phase).toBe("not_found");
  });

  it("a retried platform reports where it was published", () => {
    const status = normaliseStatus(200, {
      status: "completed",
      results: [
        {
          platform: "pinterest",
          success: false,
          error_code: "pinterest_processing_timeout",
          retried_in: { request_id: "1e6302500b4044f5a4789cd76105c9e7", success: true, post_url: "https://www.pinterest.com/pin/995647430148065922/" },
        },
      ],
      retries: [
        {
          request_id: "1e6302500b4044f5a4789cd76105c9e7",
          retry_of_request_id: "4364aeda150948e2a589de0bf545463a",
          results: [{ platform: "pinterest", success: true, post_url: "https://www.pinterest.com/pin/995647430148065922/" }],
        },
      ],
    });
    expect(status.results[0]).toMatchObject({
      state: "failed",
      retryClass: "retry_later",
      retriedIn: { requestId: "1e6302500b4044f5a4789cd76105c9e7", success: true, postUrl: "https://www.pinterest.com/pin/995647430148065922/" },
    });
    expect(status.retries[0]).toMatchObject({ requestId: "1e6302500b4044f5a4789cd76105c9e7", retryOfRequestId: "4364aeda150948e2a589de0bf545463a" });
  });

  it("a TikTok inbox draft is not a live post, and its sentence is not a URL", () => {
    const status = normaliseStatus(200, {
      status: "completed",
      results: [{ platform: "tiktok", success: true, fallback_to_inbox: true, post_url: "Video sent to Inbox (No Public URL)" }],
    });
    expect(status.results[0]).toMatchObject({ state: "inbox", postUrl: null });
  });

  it("a platform the provider is still retrying by itself is not final until the request ends", () => {
    const entry = { platform: "pinterest", success: false, status: "retryable", error_code: "pinterest_processing_timeout" };
    expect(normaliseStatus(200, { status: "in_progress", results: [entry] }).results[0].state).toBe("pending");
    expect(normaliseStatus(200, { status: "retryable", results: [entry] }).results[0]).toMatchObject({ state: "failed", retryClass: "retry_later" });
  });

  it("unknown status words keep the reader polling", () => {
    expect(normaliseStatus(200, { status: "processing", results: [] }).phase).toBe("running");
    expect(normaliseStatus(200, { status: "something_new" }).phase).toBe("running");
    expect(normaliseStatus(200, { status: "pending" }).phase).toBe("pending");
    expect(normaliseStatus(200, { status: "pending_approval" }).phase).toBe("approval");
  });
});

describe("webhook payload", () => {
  it("upload_completed carries one platform's result", () => {
    const result = normaliseWebhookResult({
      event: "upload_completed",
      request_id: "f7e8d9c0b1a2...",
      job_id: "a1b2c3d4e5f6...",
      external_id: "cms-post-8841",
      user_email: "user@example.com",
      profile_username: "your_profile_username",
      platform: "instagram",
      media_type: "video",
      title: "My Awesome Video",
      caption: "Check this out! #cool",
      result: { success: true, url: "https://www.instagram.com/p/C1234567890/", publish_id: "17987654321098765", post_id: "17987654321098765", error: null },
      created_at: "2024-03-15T14:30:00.000000",
    });
    expect(result).toMatchObject({ platform: "instagram", state: "published", postUrl: "https://www.instagram.com/p/C1234567890/", postId: "17987654321098765" });
  });

  it("a failed delivery takes the code from either level", () => {
    expect(normaliseWebhookResult({ platform: "facebook", error_code: "account_reauth_required", result: { success: false, error: "x" } })).toMatchObject({ state: "failed", retryClass: "reconnect" });
    expect(normaliseWebhookResult({ platform: "facebook", result: { success: false, error_code: "content_duplicate" } })).toMatchObject({ state: "failed", retryClass: "fix_content" });
  });
});

describe("profiles", () => {
  it("reads connected accounts in their three shapes", () => {
    const profile = normaliseProfile({
      success: true,
      profile: {
        username: "tq_a",
        social_accounts: {
          facebook: { username: "fb-1", display_name: "Acme Roofing", social_images: "https://img.example.com/a.png", reauth_required: false },
          instagram: { username: "ig-1", handle: "acmeroofing", reauth_required: true },
          bluesky: "acme.bsky.social",
          tiktok: "",
          x: null,
        },
      },
    });
    expect(profile?.accounts.map((a) => [a.platform, a.reauthRequired])).toEqual([
      ["facebook", false],
      ["instagram", true],
      ["bluesky", false],
    ]);
  });
});

describe("classification uses codes and statuses, never message text", () => {
  const requestCases: [number, Record<string, unknown>, RequestFailure][] = [
    [401, { success: false, message: "Invalid or expired token" }, "unauthorized"],
    [403, { error_code: "api_key_ip_not_allowed", ip: "1.2.3.4" }, "forbidden"],
    [403, { error_code: "PROFILE_LIMIT_REACHED" }, "profile_limit"],
    [403, { error_code: "PROFILE_BLOCKED" }, "profile_blocked"],
    [404, { error_code: "PROFILE_NOT_FOUND" }, "profile_not_found"],
    [400, { error_code: "profile_not_found" }, "profile_not_found"],
    [400, { message: "Video file and title are required" }, "invalid_request"],
    [409, { error_code: "IDEMPOTENCY_KEY_IN_USE" }, "idempotency_in_flight"],
    [409, { error_code: "scheduled_post_in_progress" }, "too_late"],
    [409, { error_code: "nothing_to_retry" }, "nothing_to_retry"],
    [409, { error_code: "job_not_finished" }, "job_not_finished"],
    [404, { error_code: "retry_media_expired" }, "retry_media_expired"],
    [401, { code: "instagram_reauth_required" }, "platform_reauth"],
    [400, { error_code: "facebook_reconnect_required" }, "platform_reauth"],
    [500, { error: "Detailed error message" }, "server"],
    [504, {}, "server"],
  ];
  it.each(requestCases)("HTTP %i %j -> %s", (status, body, failure) => {
    expect(classifyRequestFailure(status, body)).toBe(failure);
  });

  it("the same message text never changes the class", () => {
    expect(classifyRequestFailure(400, { message: "Your session expired, reconnect" })).toBe("invalid_request");
  });

  const resultCases: [string | null, string | null, boolean | null, RetryClass][] = [
    ["platform_unavailable", null, null, "retry_later"],
    ["platform_unavailable", null, false, "unknown"],
    ["x_daily_budget_reached", null, false, "retry_later"],
    ["account_restricted", "spam_restricted", null, "retry_later"],
    ["account_restricted", "identity_confirmation", null, "reconnect"],
    ["account_reauth_required", null, null, "reconnect"],
    ["config_target_missing", null, null, "reconnect"],
    ["content_duplicate", null, null, "fix_content"],
    ["MEDIA_LIMITS", null, null, "fix_content"],
    ["monthly_limit_reached", null, null, "plan"],
    ["profile_not_found", null, null, "operator"],
    ["upload_interrupted", null, null, "check_account"],
    ["x_unknown_outcome", null, true, "check_account"],
    ["a_code_added_next_year", null, true, "retry_later"],
    ["a_code_added_next_year", null, null, "unknown"],
    [null, null, null, "unknown"],
  ];
  it.each(resultCases)("result %s (%s, retryable %s) -> %s", (errorCode, restrictionReason, retryable, expected) => {
    expect(classifyResultFailure({ errorCode, restrictionReason, retryable })).toBe(expected);
  });
});
