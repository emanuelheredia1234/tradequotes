import { describe, expect, it } from "vitest";
import { AUTH_FAILURE_LIMIT, CIRCUIT_OPEN_MS, createUploadPostClient, scheduledDateValue } from "@/server/social/upload-post";
import { UploadPostError } from "@/server/social/errors";
import type { MediaFile } from "@/server/social/types";

const BASE = "https://api.upload-post.com/api";
const KEY = "test-key-123";

interface Sent {
  url: URL;
  method: string;
  headers: Record<string, string>;
  form: FormData | null;
  json: Record<string, unknown> | null;
}

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

/** A fetch that records each request and answers from a queue of replies. */
function stubFetch(replies: Reply[] | ((sent: Sent) => Reply)) {
  const sent: Sent[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = init?.body;
    const record: Sent = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      form: body instanceof FormData ? body : null,
      json: typeof body === "string" ? (JSON.parse(body) as Record<string, unknown>) : null,
    };
    sent.push(record);
    const reply = typeof replies === "function" ? replies(record) : replies.shift();
    if (!reply) throw new Error("no reply queued");
    return new Response(reply.body === undefined ? "" : JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json", ...reply.headers } });
  }) as typeof fetch;
  return { sent, fetchImpl };
}

function client(replies: Reply[] | ((sent: Sent) => Reply), now?: () => number) {
  const { sent, fetchImpl } = stubFetch(replies);
  return { sent, api: createUploadPostClient({ apiKey: KEY, baseUrl: BASE, fetch: fetchImpl, now }) };
}

const jpeg: MediaFile = { data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), filename: "ad-portrait.jpg", contentType: "image/jpeg" };
const mp4: MediaFile = { data: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), filename: "ad.mp4", contentType: "video/mp4" };

/** All values of a form, text parts as strings and file parts as "file:<name>:<type>". */
function formEntries(form: FormData): [string, string][] {
  return [...form.entries()].map(([key, value]) => [key, typeof value === "string" ? value : `file:${value.name}:${value.type}`]);
}

describe("upload requests (recipe a: one image to several platforms)", () => {
  it("sends the documented multipart fields, headers and our own ids", async () => {
    const { sent, api } = client([{ status: 200, body: { success: true, message: "Upload initiated successfully in background.", request_id: "req-ours", total_platforms: 3 } }]);
    const outcome = await api.uploadPhotos({
      profile: "tq_abc",
      platforms: ["facebook", "instagram", "pinterest"],
      photos: [jpeg],
      fields: {
        title: "New roof in Austin",
        facebook_description: "Caption",
        instagram_description: "Caption #roofing",
        pinterest_board_id: "board-1",
        pinterest_link: "http://localhost:5000/l/abc1234",
        // A caller can never override what the client controls.
        user: "someone_else",
        async_upload: "false",
        empty: "",
      },
      requestId: "req-ours",
      externalId: "pst_1:1:portrait",
      scheduledAt: null,
    });

    expect(outcome).toEqual({ kind: "accepted", httpStatus: 200, requestId: "req-ours", raw: expect.any(Object) });
    const [request] = sent;
    expect(request.method).toBe("POST");
    expect(request.url.toString()).toBe(`${BASE}/upload_photos`);
    expect(request.headers.Authorization).toBe(`Apikey ${KEY}`);
    expect(request.headers["Idempotency-Key"]).toBe("req-ours");
    // fetch must add the multipart boundary itself.
    expect(Object.keys(request.headers).map((h) => h.toLowerCase())).not.toContain("content-type");
    expect(formEntries(request.form as FormData)).toEqual([
      ["user", "tq_abc"],
      ["platform[]", "facebook"],
      ["platform[]", "instagram"],
      ["platform[]", "pinterest"],
      ["photos[]", "file:ad-portrait.jpg:image/jpeg"],
      ["title", "New roof in Austin"],
      ["facebook_description", "Caption"],
      ["instagram_description", "Caption #roofing"],
      ["pinterest_board_id", "board-1"],
      ["pinterest_link", "http://localhost:5000/l/abc1234"],
      ["async_upload", "true"],
      ["request_id", "req-ours"],
      ["external_id", "pst_1:1:portrait"],
    ]);
  });

  it("schedules with a UTC date and no timezone field, and reads the 202 job id", async () => {
    const at = new Date("2026-12-20T15:30:00.250Z");
    const { sent, api } = client([{ status: 202, body: { success: true, job_id: "scheduler_job_123", scheduled_date: "2026-12-20T15:30:00Z" } }]);
    const outcome = await api.uploadPhotos({ profile: "tq_abc", platforms: ["google_business"], photos: [jpeg], fields: {}, requestId: "k1", externalId: "e1", scheduledAt: at });
    expect(outcome).toMatchObject({ kind: "scheduled", httpStatus: 202, jobId: "scheduler_job_123", scheduledFor: new Date("2026-12-20T15:30:00Z") });
    const form = sent[0].form as FormData;
    expect(form.get("scheduled_date")).toBe("2026-12-20T15:30:00Z");
    expect(form.has("timezone")).toBe(false);
    expect(scheduledDateValue(at)).toBe("2026-12-20T15:30:00Z");
  });

  it("sends the same idempotency key on a resend of the same attempt", async () => {
    const { sent, api } = client(() => ({ status: 200, body: { success: true, request_id: "k-same" } }));
    const input = { profile: "p", platforms: ["x" as const], photos: [jpeg], fields: {}, requestId: "k-same", externalId: "e" };
    await api.uploadPhotos(input);
    await api.uploadPhotos(input);
    expect(sent.map((s) => s.headers["Idempotency-Key"])).toEqual(["k-same", "k-same"]);
    expect(sent.map((s) => (s.form as FormData).get("request_id"))).toEqual(["k-same", "k-same"]);
  });
});

describe("credentials", () => {
  it("sends a key pasted with surrounding white space as the bare key", async () => {
    const { sent, fetchImpl } = stubFetch([{ status: 200, body: { success: true, plan: "Basic" } }]);
    await createUploadPostClient({ apiKey: `  ${KEY}\n`, baseUrl: BASE, fetch: fetchImpl }).me();
    expect(sent[0].headers.Authorization).toBe(`Apikey ${KEY}`);
  });
});

describe("upload requests (recipe b: one video)", () => {
  it("posts the video, its cover and repeated tags to /upload", async () => {
    const cover: MediaFile = { data: new Uint8Array([0xff, 0xd8]), filename: "cover.jpg", contentType: "image/jpeg" };
    const { sent, api } = client([{ status: 200, body: { success: true, request_id: "v1", total_platforms: 4 } }]);
    await api.uploadVideo({
      profile: "tq_abc",
      platforms: ["instagram", "tiktok", "youtube", "facebook"],
      video: mp4,
      cover,
      fields: { title: "Deck rebuild", media_type: "REELS", share_to_feed: "true", post_mode: "DIRECT_POST", disable_inbox_fallback: "true", privacyStatus: "public", facebook_media_type: "REELS" },
      lists: { "tags[]": ["deck", "carpentry"] },
      requestId: "v1",
      externalId: "pst_2:1:video",
    });
    const request = sent[0];
    expect(request.url.pathname).toBe("/api/upload");
    const entries = formEntries(request.form as FormData);
    expect(entries.filter(([k]) => k === "platform[]").map(([, v]) => v)).toEqual(["instagram", "tiktok", "youtube", "facebook"]);
    expect(entries).toContainEqual(["video", "file:ad.mp4:video/mp4"]);
    expect(entries).toContainEqual(["cover_image", "file:cover.jpg:image/jpeg"]);
    expect(entries.filter(([k]) => k === "tags[]").map(([, v]) => v)).toEqual(["deck", "carpentry"]);
    for (const pair of [
      ["media_type", "REELS"],
      ["share_to_feed", "true"],
      ["post_mode", "DIRECT_POST"],
      ["disable_inbox_fallback", "true"],
      ["privacyStatus", "public"],
      ["facebook_media_type", "REELS"],
      ["async_upload", "true"],
    ]) {
      expect(entries).toContainEqual(pair);
    }
  });
});

describe("reads and actions", () => {
  it("reads the status by request id or by job id", async () => {
    const { sent, api } = client(() => ({ status: 200, body: { status: "in_progress", results: [] } }));
    await api.getStatus({ requestId: "r 1" });
    await api.getStatus({ jobId: "j1" });
    expect(sent.map((s) => [s.method, s.url.pathname, s.url.search])).toEqual([
      ["GET", "/api/uploadposts/status", "?request_id=r+1"],
      ["GET", "/api/uploadposts/status", "?job_id=j1"],
    ]);
  });

  it("answers a 404 status read as not found rather than an error", async () => {
    const { api } = client([{ status: 404, body: { request_id: "nonexistent-id", status: "not_found", message: "No upload request found with this ID" } }]);
    expect((await api.getStatus({ requestId: "nonexistent-id" })).phase).toBe("not_found");
  });

  it("cancels a scheduled job and tells 'too late' and 'not found' apart", async () => {
    const { sent, api } = client([
      { status: 200, body: { success: true, message: "Job cancelled", credits_refunded: 1 } },
      { status: 409, body: { success: false, error: "in progress", error_code: "scheduled_post_in_progress" } },
      { status: 404, body: { success: false, message: "Job not found" } },
    ]);
    expect(await api.cancelScheduled("job/1")).toEqual({ kind: "cancelled" });
    expect(await api.cancelScheduled("j2")).toEqual({ kind: "too_late" });
    expect(await api.cancelScheduled("j3")).toEqual({ kind: "not_found" });
    expect(sent[0].method).toBe("DELETE");
    expect(sent[0].url.pathname).toBe("/api/uploadposts/schedule/job%2F1");
  });

  it("reads a 409 on cancel without a code as 'too late', the only meaning that status has there", async () => {
    // The cancel page documents no code for this 409; the edit page does. Either way nothing was changed.
    const { api } = client([{ status: 409, body: { success: false, error: "Job is being published" } }]);
    expect(await api.cancelScheduled("j4")).toEqual({ kind: "too_late" });
  });

  it("maps every documented answer of the retry endpoint", async () => {
    const { sent, api } = client([
      { status: 200, body: { success: true, request_id: "new-req", job_id: "j9", retried_platforms: ["Pinterest"], message: "Retry started" } },
      { status: 409, body: { success: false, error_code: "nothing_to_retry", published_in: { pinterest: "earlier-req" } } },
      { status: 409, body: { success: false, error_code: "job_not_finished" } },
      { status: 404, body: { success: false, error_code: "retry_media_expired" } },
      { status: 404, body: { success: false, error: "not found" } },
    ]);
    expect(await api.retryFailed({ requestId: "orig" })).toMatchObject({ kind: "retried", requestId: "new-req", jobId: "j9", retriedPlatforms: ["pinterest"] });
    expect(await api.retryFailed({ requestId: "orig" })).toEqual({ kind: "nothing_to_retry", publishedIn: { pinterest: "earlier-req" } });
    expect(await api.retryFailed({ jobId: "j" })).toEqual({ kind: "job_not_finished" });
    expect(await api.retryFailed({ requestId: "orig" })).toEqual({ kind: "media_expired" });
    expect(await api.retryFailed({ requestId: "orig" })).toEqual({ kind: "not_found" });
    expect(sent[0].json).toEqual({ request_id: "orig" });
    expect(sent[2].json).toEqual({ job_id: "j" });
    expect(sent[0].headers["Content-Type"]).toBe("application/json");
  });

  it("treats 'username already in use' as an existing profile", async () => {
    const { sent, api } = client([
      { status: 201, body: { success: true, profile: { username: "tq_a" } } },
      { status: 409, body: { success: false, message: "Username already in use" } },
    ]);
    expect(await api.createProfile("tq_a", "  Acme \n Roofing ")).toEqual({ created: true });
    expect(await api.createProfile("tq_a", "Acme")).toEqual({ created: false });
    expect(sent[0].json).toEqual({ username: "tq_a", display_name: "Acme Roofing" });
  });

  it("asks for a connect link with the full white-label settings and returns only the URL", async () => {
    const { sent, api } = client([{ status: 200, body: { success: true, access_url: "https://connect.upload-post.com/?token=abc", duration: "48h" } }]);
    const { url } = await api.generateConnectUrl({
      profile: "tq_a",
      redirectUrl: "https://app.example.com/app/settings/social?connected=1",
      logoUrl: null,
      title: "Connect your social accounts",
      description: "Choose where Acme posts.",
      buttonText: "Back to TradeQuotes",
      platforms: ["facebook", "instagram"],
    });
    expect(url).toBe("https://connect.upload-post.com/?token=abc");
    expect(sent[0].url.pathname).toBe("/api/uploadposts/users/generate-jwt");
    expect(sent[0].json).toEqual({
      username: "tq_a",
      redirect_url: "https://app.example.com/app/settings/social?connected=1",
      connect_title: "Connect your social accounts",
      connect_description: "Choose where Acme posts.",
      redirect_button_text: "Back to TradeQuotes",
      platforms: ["facebook", "instagram"],
      show_calendar: false,
      // Sticky on the profile at the provider: sent every time so a link can never turn read-only.
      readonly_calendar: false,
    });
  });

  it("lists and pins destinations with the profile named on every call", async () => {
    const { sent, api } = client([
      { status: 200, body: { success: true, pages: [{ id: "p1", name: "Acme Roofing", picture: "https://img.example.com/p1.png" }, { page_id: "p2", page_name: "Acme Gutters" }], selected_page_id: "p2" } },
      { status: 200, body: { success: true, boards: [{ id: "b1", name: "Roofs" }] } },
      { status: 200, body: { success: true, locations: [{ name: "locations/111", title: "Acme - Austin" }], selected_location_id: null } },
      { status: 404, body: { success: false, error_code: "profile_not_found" } },
      { status: 200, body: { success: true, facebook_page_id: "p1" } },
      { status: 200, body: { success: true } },
    ]);
    expect(await api.listFacebookPages("tq_a")).toEqual({
      options: [
        { id: "p1", name: "Acme Roofing", pictureUrl: "https://img.example.com/p1.png" },
        { id: "p2", name: "Acme Gutters", pictureUrl: null },
      ],
      selectedId: "p2",
    });
    expect((await api.listPinterestBoards("tq_a")).options).toEqual([{ id: "b1", name: "Roofs", pictureUrl: null }]);
    expect((await api.listGoogleBusinessLocations("tq_a")).options).toEqual([{ id: "locations/111", name: "Acme - Austin", pictureUrl: null }]);
    expect(await api.listLinkedinPages("tq_a")).toEqual({ options: [], selectedId: null });
    await api.pinFacebookPage("tq_a", "p1");
    await api.pinGoogleBusinessLocation("tq_a", null);
    expect(sent.map((s) => `${s.method} ${s.url.pathname}${s.url.search}`)).toEqual([
      "GET /api/uploadposts/users/facebook-page?profile_username=tq_a",
      "GET /api/uploadposts/pinterest/boards?user=tq_a",
      "GET /api/uploadposts/users/google-business-location?profile_username=tq_a",
      "GET /api/uploadposts/users/linkedin-page?profile_username=tq_a",
      "POST /api/uploadposts/users/facebook-page",
      "DELETE /api/uploadposts/users/google-business-location",
    ]);
    expect(sent[4].json).toEqual({ profile_username: "tq_a", facebook_page_id: "p1" });
    expect(sent[5].json).toEqual({ profile_username: "tq_a" });
  });

  it("disconnects one platform and reads the plan", async () => {
    const { sent, api } = client([
      { status: 200, body: { success: true, message: "ok" } },
      { status: 200, body: { success: true, message: "Token is valid", email: "ops@example.com", plan: "Professional", api_usage: { used: 12, limit: null, unlimited: true } } },
    ]);
    await api.disconnectAccount("tq_a", "tiktok");
    expect(sent[0].json).toEqual({ profile_username: "tq_a", social_platform: "tiktok" });
    expect(await api.me()).toMatchObject({ plan: "Professional", tier: "professional", usage: { used: 12, unlimited: true } });
  });
});

describe("refusals", () => {
  async function refusal(reply: Reply, call: (api: ReturnType<typeof client>["api"]) => Promise<unknown>): Promise<UploadPostError> {
    const { api } = client([reply]);
    const err = await call(api).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UploadPostError);
    return err as UploadPostError;
  }
  const upload = (platforms: ("facebook" | "tiktok" | "instagram")[]) => (api: ReturnType<typeof client>["api"]) =>
    api.uploadPhotos({ profile: "p", platforms, photos: [jpeg], fields: {}, requestId: "k", externalId: "e" });

  it("never keeps other tenants' profile names or the operator email on an error", async () => {
    const err = await refusal(
      { status: 400, body: { success: false, message: "Username not associated with any profile", error_code: "profile_not_found", available_profiles: ["tq_other_tenant"], next_step: "Create it", feedback: { ask: "tell us" } } },
      upload(["facebook"]),
    );
    expect(err.failure).toBe("profile_not_found");
    expect(err.retryClass).toBe("operator");
    expect(JSON.stringify(err.body)).not.toContain("tq_other_tenant");
    expect(err.body).not.toHaveProperty("feedback");
    expect(err.message).not.toContain("Username not associated");
  });

  it("reads the four meanings of a 429 from the body shape", async () => {
    expect((await refusal({ status: 429, body: { success: false, platform: "Instagram", used_last_24h: 50, cap: 50 } }, upload(["instagram"]))).failure).toBe("daily_platform_cap");
    const cap = await refusal({ status: 429, body: { success: false, platform: "Instagram", used_last_24h: 50, cap: 50 } }, upload(["instagram"]));
    expect(cap.platform).toBe("instagram");
    expect((await refusal({ status: 429, body: { success: false, usage: { count: 10, limit: 10 } } }, upload(["facebook"]))).failure).toBe("monthly_limit");
    expect((await refusal({ status: 429, body: { success: false, error_code: "SCHEDULED_POSTS_LIMIT" } }, upload(["facebook"]))).failure).toBe("scheduled_posts_limit");
    expect((await refusal({ status: 429, body: {} }, upload(["facebook"]))).failure).toBe("rate_limited");
  });

  it("reads TikTok's uncoded 403 as the plan, and an uncoded upload 404 as our own account", async () => {
    const plan = await refusal({ status: 403, body: { success: false, message: "TikTok uploads are not available on the Free plan." } }, upload(["tiktok", "facebook"]));
    expect([plan.failure, plan.retryClass]).toEqual(["plan_required", "plan"]);
    const account = await refusal({ status: 404, body: { success: false, message: "User not found" } }, upload(["facebook"]));
    expect([account.failure, account.retryClass]).toEqual(["account_not_found", "operator"]);
    const conflict = await refusal({ status: 409, body: { success: false, error_code: "IDEMPOTENCY_KEY_IN_USE" } }, upload(["facebook"]));
    expect([conflict.failure, conflict.retryClass]).toEqual(["idempotency_in_flight", "retry_later"]);
    const noAccounts = await refusal({ status: 400, body: { success: false, message: "None of the requested platforms are valid", invalid_platforms: { linkedin: "x" } } }, upload(["facebook"]));
    expect([noAccounts.failure, noAccounts.retryClass]).toEqual(["no_connected_platforms", "reconnect"]);
    const server = await refusal({ status: 502, body: "<html>" }, upload(["facebook"]));
    expect([server.failure, server.retryClass, server.httpStatus]).toEqual(["server", "retry_later", 502]);
  });

  it("turns a dropped connection into a retryable network failure", async () => {
    const api = createUploadPostClient({
      apiKey: KEY,
      baseUrl: BASE,
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    const err = await api.getStatus({ requestId: "r" }).catch((e: unknown) => e);
    expect(err).toMatchObject({ failure: "network", httpStatus: 0, retryClass: "retry_later" });
  });

  it("waits for X-RateLimit-Reset after a 429 without calling again", async () => {
    let now = 1_800_000_000_000;
    const reset = Math.floor(now / 1000) + 40;
    const { sent, api } = client(
      [
        { status: 429, body: {}, headers: { "X-RateLimit-Reset": String(reset) } },
        { status: 200, body: { status: "completed", results: [] } },
      ],
      () => now,
    );
    const first = await api.getStatus({ requestId: "r" }).catch((e: unknown) => e);
    expect(first).toMatchObject({ failure: "rate_limited", retryAt: new Date(reset * 1000) });
    const blocked = await api.getStatus({ requestId: "r" }).catch((e: unknown) => e);
    expect(blocked).toMatchObject({ failure: "rate_limited", httpStatus: 0 });
    expect(sent).toHaveLength(1);
    now = reset * 1000 + 1;
    expect((await api.getStatus({ requestId: "r" })).phase).toBe("done");
    expect(sent).toHaveLength(2);
  });

  it("stops calling after repeated API-key rejections, long before the provider's IP block", async () => {
    let now = 1_800_000_000_000;
    const { sent, api } = client(() => ({ status: 401, body: { success: false, message: "Invalid or expired token" } }), () => now);
    for (let i = 0; i < AUTH_FAILURE_LIMIT; i++) {
      const err = await api.me().catch((e: unknown) => e);
      expect(err).toMatchObject({ failure: "unauthorized", retryClass: "operator" });
    }
    for (let i = 0; i < 5; i++) {
      const err = await api.me().catch((e: unknown) => e);
      expect(err).toMatchObject({ failure: "circuit_open", httpStatus: 0 });
    }
    expect(sent).toHaveLength(AUTH_FAILURE_LIMIT);
    expect(sent.length).toBeLessThan(10);
    // After the pause one more rejection closes the circuit again at once.
    now += CIRCUIT_OPEN_MS + 1;
    await api.me().catch(() => undefined);
    expect(sent).toHaveLength(AUTH_FAILURE_LIMIT + 1);
    expect(await api.me().catch((e: unknown) => e)).toMatchObject({ failure: "circuit_open" });
  });
});
