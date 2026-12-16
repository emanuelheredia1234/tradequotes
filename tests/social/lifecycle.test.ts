import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Asset, Business } from "@/server/db/schema";
import { resetEnvCache } from "@/server/env";
import { setSocialClient } from "@/server/social/client";
import { UploadPostError } from "@/server/social/errors";
import { cancelPost, createPost, markPostFailed, publishPostJob, retryPost, syncPostJob } from "@/server/social/publish";
import { resetPlanCache } from "@/server/social/accounts";
import { handleWebhook } from "@/server/social/webhook";
import type { NormalisedStatus, RequestFailure, SubmitOutcome } from "@/server/social/types";
import { FakeClient, result, status, type Upload } from "./fake-client";
import { accounts, attemptsOf, clearJobs, createCreative, createTenant, postRow, queuedJobs, targetsOf } from "./helpers";

/**
 * The rows of the post state machine (research notes, lifecycle 10.4-10.6)
 * that are about time and concurrency: lost answers, replays, races between
 * workers, webhooks and contractors, and the provider's refusals.
 */

const media = vi.hoisted(() => ({ jpeg: Buffer.alloc(0), assets: new Map<string, unknown>() }));

vi.mock("@/server/campaigns/render", () => ({
  ensureVariant: vi.fn(async (creative: { id: string; businessId: string }, format: string) => ({ id: `ast_${creative.id}_${format}`, businessId: creative.businessId, mime: "image/jpeg", storageKey: `k/${format}` })),
}));

vi.mock("@/server/media/assets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/media/assets")>();
  return { ...actual, getAsset: vi.fn(async (id: string) => media.assets.get(id) ?? null), readAsset: vi.fn(async () => media.jpeg) };
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SECRET = "whsec_lifecycle";

let fake: FakeClient;
let business: Business;

beforeEach(async () => {
  media.jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#888" } }).jpeg().toBuffer();
  fake = new FakeClient();
  setSocialClient(fake);
  resetPlanCache();
  process.env.UPLOAD_POST_WEBHOOK_SECRET = SECRET;
  resetEnvCache();
  await clearJobs();
  business = (
    await createTenant("Acme Roofing", {
      accounts: accounts(["facebook", "instagram", "google_business", "pinterest", "tiktok"]),
      targets: { facebookPageId: "page-1", googleBusinessLocationId: "locations/1", pinterestBoardId: "board-1" },
    })
  ).business;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env.UPLOAD_POST_WEBHOOK_SECRET;
  resetEnvCache();
});

afterAll(async () => {
  setSocialClient(null);
  await closeDb();
});

function at(time: number): void {
  vi.useFakeTimers({ toFake: ["Date"], now: time });
}

const refusal = (failure: RequestFailure, extra: { httpStatus?: number; retryAt?: Date; platform?: string } = {}) =>
  new UploadPostError({ operation: "upload photos", httpStatus: extra.httpStatus ?? 429, errorCode: null, failure, retryAt: extra.retryAt ?? null, platform: extra.platform ?? null });

const accepted = async (upload: Upload): Promise<SubmitOutcome> => ({ kind: "accepted", httpStatus: 200, requestId: upload.requestId, raw: {} });

async function postNow(platforms: Parameters<typeof createPost>[1]["platforms"]) {
  const creative = await createCreative(business);
  return createPost(business, { creativeId: creative.id, platforms, scheduledAt: null });
}

/** A signed upload_completed delivery, through the real verifier. */
async function webhook(payload: Record<string, unknown>) {
  const body = JSON.stringify({ event: "upload_completed", profile_username: business.social.profile, ...payload });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = new Headers({
    "x-upload-post-timestamp": timestamp,
    "x-upload-post-signature": "sha256=" + createHmac("sha256", SECRET).update(`${timestamp}.${body}`).digest("hex"),
    "x-upload-post-delivery": `dlv_${Math.random().toString(36).slice(2)}`,
  });
  return handleWebhook(headers, new TextEncoder().encode(body));
}

/** A promise the test resolves by hand, to hold a provider call open. */
function gate<T>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (open = resolve));
  return { promise, open };
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!condition()) throw new Error("condition never became true");
}

/**
 * Runs `between` just before the next claim on the posts table (the
 * conditional update every submit, cancel and retry starts with). This is the
 * window between a caller's first read and its claim.
 */
async function beforeNextClaim(between: () => Promise<unknown>): Promise<void> {
  const db = await getDb();
  const original = db.update.bind(db);
  let armed = true;
  vi.spyOn(db, "update").mockImplementation(((table: Parameters<typeof db.update>[0]) => {
    if (armed && table === schema.posts) {
      armed = false;
      const builder = { set: (values: Record<string, unknown>) => ({ where: (condition: unknown) => ({ returning: async (fields: unknown) => {
        await between();
        return original(schema.posts).set(values).where(condition as never).returning(fields as never);
      } }) }) };
      return builder as unknown as ReturnType<typeof db.update>;
    }
    return original(table);
  }) as typeof db.update);
}

describe("lost answers and replays", () => {
  it("a webhook that reveals a lost upload's request id never leads to a second key or upload", async () => {
    const view = await postNow(["facebook"]);
    fake.onUpload = async () => {
      throw refusal("network", { httpStatus: 0 });
    };
    await expect(publishPostJob(view.id)).rejects.toBeInstanceOf(UploadPostError);
    const [open] = await attemptsOf(view.id);

    // The provider did receive it, and says so before our retry runs.
    expect((await webhook({ request_id: open.idempotencyKey, external_id: open.externalId, platform: "facebook", result: { success: true } })).status).toBe(200);
    const target = (await targetsOf(view.id)).facebook;
    expect([target.status, target.requestId]).toEqual(["publishing", open.idempotencyKey]);

    fake.onUpload = accepted;
    await publishPostJob(view.id);
    expect(fake.uploads).toHaveLength(1);
    expect((await attemptsOf(view.id)).map((a) => a.idempotencyKey)).toEqual([open.idempotencyKey]);
  });

  it("an upload the hand-off job gave up on is followed again once a webhook proves it arrived", async () => {
    const view = await postNow(["facebook"]);
    fake.onUpload = async () => {
      throw refusal("server", { httpStatus: 504 });
    };
    await expect(publishPostJob(view.id)).rejects.toBeInstanceOf(UploadPostError);
    await markPostFailed(view.id, "gave up");
    expect((await postRow(view.id)).status).toBe("failed");
    const [open] = await attemptsOf(view.id);

    await webhook({ request_id: open.idempotencyKey, external_id: open.externalId, platform: "facebook", result: { success: true } });
    expect((await queuedJobs("post.sync", { postId: view.id })).length).toBe(1);
    fake.onStatus = async () => status("done", [result("facebook", "published")]);
    await syncPostJob(view.id);
    expect((await postRow(view.id)).status).toBe("published");
  });

  it("the retry of a give-up replays the unanswered upload under its own key", async () => {
    const view = await postNow(["facebook"]);
    fake.onUpload = async () => {
      throw refusal("network", { httpStatus: 0 });
    };
    await expect(publishPostJob(view.id)).rejects.toBeInstanceOf(UploadPostError);
    await markPostFailed(view.id, "gave up");
    const [open] = await attemptsOf(view.id);

    await retryPost(business, view.id);
    fake.onStatus = async () => status("not_found", []);
    fake.onUpload = accepted;
    await publishPostJob(view.id);
    expect(fake.uploads.map((u) => u.requestId)).toEqual([open.idempotencyKey, open.idempotencyKey]);
    expect(await attemptsOf(view.id)).toHaveLength(1);
  });

  it("a webhook that lands before the upload's answer is stored changes nothing for the hand-off", async () => {
    const view = await postNow(["facebook"]);
    const answer = gate<SubmitOutcome>();
    fake.onUpload = () => answer.promise;
    const job = publishPostJob(view.id);
    await until(() => fake.uploads.length === 1);
    const [attempt] = await attemptsOf(view.id);
    expect(attempt.httpStatus).toBeNull();

    await webhook({ request_id: attempt.idempotencyKey, external_id: attempt.externalId, platform: "facebook", result: { success: true } });
    answer.open({ kind: "accepted", httpStatus: 200, requestId: attempt.idempotencyKey, raw: {} });
    await job;

    const [stored] = await attemptsOf(view.id);
    expect([stored.httpStatus, stored.requestId]).toEqual([200, attempt.idempotencyKey]);
    expect((await targetsOf(view.id)).facebook).toMatchObject({ status: "publishing", requestId: attempt.idempotencyKey });
    expect(fake.uploads).toHaveLength(1);
  });

  it("a job re-run after a crash between writing the attempt and storing the answer replays the same key", async () => {
    const start = Date.now();
    const view = await postNow(["facebook"]);
    fake.onUpload = async () => {
      throw refusal("network", { httpStatus: 0 });
    };
    await expect(publishPostJob(view.id)).rejects.toBeInstanceOf(UploadPostError);
    // A crash leaves the claim behind: the finally block never ran.
    const db = await getDb();
    await db.update(schema.posts).set({ handoffState: "submitting", updatedAt: new Date(start) }).where(eq(schema.posts.id, view.id));

    fake.onUpload = accepted;
    fake.onStatus = async () => status("not_found", []);
    expect(await publishPostJob(view.id)).toEqual({ deferred: "another worker is submitting this post" });
    expect(fake.uploads).toHaveLength(1);

    at(start + 11 * MINUTE);
    await publishPostJob(view.id);
    const [attempt] = await attemptsOf(view.id);
    expect(fake.uploads.map((u) => u.requestId)).toEqual([attempt.idempotencyKey, attempt.idempotencyKey]);
    expect((await targetsOf(view.id)).facebook.status).toBe("publishing");
  });

  it("409 IDEMPOTENCY_KEY_IN_USE keeps the attempt open and sends the same key again shortly", async () => {
    const view = await postNow(["facebook"]);
    fake.onUpload = async () => {
      throw refusal("idempotency_in_flight", { httpStatus: 409 });
    };
    const first = await publishPostJob(view.id);
    const [attempt] = await attemptsOf(view.id);
    expect(attempt.httpStatus).toBeNull();
    expect(new Date(String(first.deferredUntil)).getTime() - Date.now()).toBeLessThanOrEqual(10_000);
    expect(await queuedJobs("post.publish", { postId: view.id })).toHaveLength(2);

    fake.onStatus = async () => status("not_found", []);
    fake.onUpload = accepted;
    await publishPostJob(view.id);
    expect(fake.uploads.map((u) => u.requestId)).toEqual([attempt.idempotencyKey, attempt.idempotencyKey]);
    expect(await attemptsOf(view.id)).toHaveLength(1);
  });
});

describe("refusals with 429", () => {
  it("a rate limit closes the refused attempt and comes back at the reset time with a fresh one", async () => {
    const view = await postNow(["facebook"]);
    const reset = new Date(Date.now() + 90_000);
    fake.onUpload = async () => {
      throw refusal("rate_limited", { retryAt: reset });
    };
    expect((await publishPostJob(view.id)).deferredUntil).toBe(reset.toISOString());
    const [refused] = await attemptsOf(view.id);
    expect(refused.httpStatus).toBe(429);
    expect((await targetsOf(view.id)).facebook).toMatchObject({ status: "pending", requestId: null });
    expect((await queuedJobs("post.publish", { postId: view.id })).some((j) => j.runAt.getTime() === reset.getTime())).toBe(true);

    fake.onUpload = accepted;
    await publishPostJob(view.id);
    expect(fake.uploads).toHaveLength(2);
    expect(fake.uploads[1].requestId).not.toBe(refused.idempotencyKey);
  });

  it("the monthly allowance holds the post for the operator", async () => {
    const view = await postNow(["facebook"]);
    fake.onUpload = async () => {
      throw refusal("monthly_limit");
    };
    const outcome = await publishPostJob(view.id);
    expect(new Date(String(outcome.deferredUntil)).getTime() - Date.now()).toBeGreaterThan(14 * MINUTE);
    expect((await postRow(view.id)).status).toBe("scheduled");
  });

  it("the pending-scheduled-posts limit moves the hand-off to ten minutes before the post is due", async () => {
    const due = new Date(Date.now() + 5 * HOUR);
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: due });
    fake.onUpload = async () => {
      throw refusal("scheduled_posts_limit");
    };
    await publishPostJob(view.id);
    expect((await postRow(view.id)).handoffAt?.toISOString()).toBe(new Date(due.getTime() - 10 * MINUTE).toISOString());
  });

  it("a daily cap on one platform fails that platform and sends the others", async () => {
    const view = await postNow(["facebook", "instagram"]);
    let calls = 0;
    fake.onUpload = async (upload) => {
      calls += 1;
      if (calls === 1) throw refusal("daily_platform_cap", { platform: "instagram" });
      return accepted(upload);
    };
    await publishPostJob(view.id);
    expect(fake.uploads.map((u) => u.platforms)).toEqual([["facebook", "instagram"], ["facebook"]]);
    const targets = await targetsOf(view.id);
    expect([targets.instagram.status, targets.instagram.errorCode]).toEqual(["failed", "daily_cap_reached"]);
    expect(targets.facebook.status).toBe("publishing");
  });
});

describe("status reads", () => {
  it("'not found' changes nothing and keeps reading until the ceiling", async () => {
    const start = Date.now();
    const view = await postNow(["facebook"]);
    await publishPostJob(view.id);
    await clearJobs();
    fake.onStatus = async () => status("not_found", []);
    at(start + MINUTE);
    await syncPostJob(view.id);
    expect((await targetsOf(view.id)).facebook.status).toBe("publishing");
    expect(await queuedJobs("post.sync", { postId: view.id })).toHaveLength(1);

    at(start + 25 * HOUR);
    await syncPostJob(view.id);
    expect((await targetsOf(view.id)).facebook.status).toBe("unknown");
  });

  it("a request that failed without results leaves every platform 'unknown', never 'failed'", async () => {
    const view = await postNow(["facebook", "instagram"]);
    await publishPostJob(view.id);
    fake.onStatus = async () => ({ ...status("done", []), status: "failed" });
    await syncPostJob(view.id);
    const targets = await targetsOf(view.id);
    expect([targets.facebook.status, targets.instagram.status]).toEqual(["unknown", "unknown"]);
    const post = await postRow(view.id);
    expect([post.status, post.failureReason]).toEqual(["failed", "stalled"]);
    await expect(retryPost(business, view.id)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Check your") });
  });

  it("an older read finishing after a newer one cannot undo the newer outcome", async () => {
    const due = new Date(Date.now() + 3 * HOUR);
    // Created a day ahead, so the hand-off below happens at its own time and the post waits at the provider.
    at(due.getTime() - 24 * HOUR);
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: due });
    fake.onUpload = async () => ({ kind: "scheduled", httpStatus: 202, jobId: "job-race", requestId: null, scheduledFor: due, raw: {} });
    await publishPostJob(view.id);

    at(due.getTime() + 3 * MINUTE);
    const stale = gate<NormalisedStatus>();
    let reads = 0;
    fake.onStatus = async () => {
      reads += 1;
      // The first read is served the provider's cached "pending"; the second sees the finished job.
      return reads === 1 ? stale.promise : status("done", [result("facebook", "published")]);
    };
    const older = syncPostJob(view.id);
    await until(() => reads === 1);
    await syncPostJob(view.id);
    expect((await targetsOf(view.id)).facebook.status).toBe("published");
    stale.open(status("pending", []));
    await older;
    expect((await targetsOf(view.id)).facebook.status).toBe("published");
    expect((await postRow(view.id)).status).toBe("published");
  });
});

describe("TikTok's late address", () => {
  it("re-reads keep the publishing time, a final read without the entry does not undo it, and the reads stop after a day", async () => {
    const start = Date.now();
    const video = await createCreative(business, { kind: "video", assetId: "ast_tt" });
    media.assets.set("ast_tt", { id: "ast_tt", businessId: business.id, mime: "video/mp4", storageKey: "v" } as Partial<Asset>);
    const view = await createPost(business, { creativeId: video.id, platforms: ["tiktok"], scheduledAt: null });
    await publishPostJob(view.id);
    const publishedAt = new Date(start + 30_000);
    fake.onStatus = async () => status("done", [result("tiktok", "published", { postUrl: null, postId: "temp", publishedAt })]);
    await syncPostJob(view.id);

    // Later reads omit upload_timestamp, and one even omits the platform.
    for (const [offset, results] of [
      [HOUR, [result("tiktok", "published", { postUrl: null, postId: "temp", publishedAt: null })]],
      [6 * HOUR, []],
      [24 * HOUR, [result("tiktok", "published", { postUrl: null, postId: "temp", publishedAt: null })]],
    ] as const) {
      await clearJobs();
      at(publishedAt.getTime() + offset + MINUTE);
      fake.onStatus = async () => status("done", [...results]);
      await syncPostJob(view.id);
      const target = (await targetsOf(view.id)).tiktok;
      expect([target.status, target.publishedAt?.toISOString()]).toEqual(["published", publishedAt.toISOString()]);
    }
    expect(await queuedJobs("post.sync", { postId: view.id })).toHaveLength(0);
  });
});

describe("cancel", () => {
  it("a provider failure leaves the post as it was, including the part never handed over", async () => {
    const due = new Date(Date.now() + 2 * HOUR);
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook", "google_business"], scheduledAt: due });
    fake.onUpload = async (upload) => {
      if (upload.platforms.includes("google_business")) throw refusal("rate_limited", { retryAt: new Date(Date.now() + MINUTE) });
      return { kind: "scheduled", httpStatus: 202, jobId: "job-fb", requestId: null, scheduledFor: due, raw: {} };
    };
    await publishPostJob(view.id);
    fake.onCancel = async () => {
      throw new UploadPostError({ operation: "cancel scheduled post", httpStatus: 409, errorCode: "something_new", failure: "conflict" });
    };
    await expect(cancelPost(business, view.id)).rejects.toMatchObject({ status: 503 });
    const targets = await targetsOf(view.id);
    expect([targets.facebook.status, targets.google_business.status, targets.google_business.errorCode]).toEqual(["pending", "pending", null]);
    expect((await postRow(view.id)).status).toBe("scheduled");
  });

  it("is refused while an upload's answer is lost, because the provider may already hold it", async () => {
    const view = await postNow(["facebook"]);
    fake.onUpload = async () => {
      throw refusal("network", { httpStatus: 0 });
    };
    await expect(publishPostJob(view.id)).rejects.toBeInstanceOf(UploadPostError);
    await expect(cancelPost(business, view.id)).rejects.toMatchObject({ status: 409 });
    expect((await postRow(view.id)).status).toBe("scheduled");
    expect((await targetsOf(view.id)).facebook.status).toBe("pending");
  });

  it("'too late' (409 scheduled_post_in_progress) keeps the platform going and reports it", async () => {
    const due = new Date(Date.now() + 2 * HOUR);
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: due });
    fake.onUpload = async () => ({ kind: "scheduled", httpStatus: 202, jobId: "job-late", requestId: null, scheduledFor: due, raw: {} });
    await publishPostJob(view.id);
    fake.onCancel = async () => ({ kind: "too_late" });
    expect(await cancelPost(business, view.id)).toEqual({ canceled: false, tooLateFor: ["facebook"] });
    expect((await targetsOf(view.id)).facebook).toMatchObject({ status: "publishing", jobId: "job-late" });
  });
});

describe("races with the submission claim", () => {
  it("a hand-off job that takes the claim after a cancel finished sends nothing", async () => {
    const view = await postNow(["facebook"]);
    await beforeNextClaim(() => cancelPost(business, view.id));
    expect(await publishPostJob(view.id)).toEqual({ skipped: "post is canceled" });
    expect(fake.uploads).toHaveLength(0);
    expect((await postRow(view.id)).status).toBe("canceled");
  });

  it("a hand-off job that takes the claim after another one finished never mints a second key", async () => {
    const view = await postNow(["facebook"]);
    fake.onUpload = accepted;
    await beforeNextClaim(() => publishPostJob(view.id));
    await publishPostJob(view.id);
    expect(fake.uploads).toHaveLength(1);
    expect(await attemptsOf(view.id)).toHaveLength(1);
  });

  it("two retries of the same post ask the provider once", async () => {
    const view = await postNow(["facebook"]);
    fake.onUpload = async (upload) => ({ kind: "finished", httpStatus: 200, requestId: upload.requestId, raw: {}, results: [result("facebook", "failed", { errorCode: "platform_unavailable", retryClass: "retry_later" })] });
    await publishPostJob(view.id);
    await beforeNextClaim(() => retryPost(business, view.id));
    await expect(retryPost(business, view.id)).rejects.toMatchObject({ status: 409 });
    expect(fake.retries).toHaveLength(1);
  });

  it("only the platforms the provider says it retried follow the new request", async () => {
    const view = await postNow(["facebook", "instagram"]);
    fake.onUpload = async (upload) => ({
      kind: "finished",
      httpStatus: 200,
      requestId: upload.requestId,
      raw: {},
      results: [result("facebook", "failed", { errorCode: "platform_unavailable", retryClass: "retry_later" }), result("instagram", "failed", { errorCode: "platform_unavailable", retryClass: "retry_later" })],
    });
    await publishPostJob(view.id);
    fake.onRetry = async () => ({ kind: "retried", requestId: "retry-1", jobId: null, retriedPlatforms: ["instagram"], raw: {} });
    expect(await retryPost(business, view.id)).toEqual({ retried: ["instagram"], needsCheck: [] });
    const targets = await targetsOf(view.id);
    expect([targets.instagram.status, targets.instagram.requestId]).toEqual(["publishing", "retry-1"]);
    expect(targets.facebook.status).toBe("failed");
  });
});

describe("hand-off checks", () => {
  it("a Pinterest board removed after scheduling fails Pinterest alone instead of the whole request", async () => {
    const video = await createCreative(business, { kind: "video", assetId: "ast_pin" });
    media.assets.set("ast_pin", { id: "ast_pin", businessId: business.id, mime: "video/mp4", storageKey: "v" } as Partial<Asset>);
    const view = await createPost(business, { creativeId: video.id, platforms: ["pinterest", "instagram"], scheduledAt: null });
    const db = await getDb();
    await db.update(schema.businesses).set({ social: { ...business.social, targets: { facebookPageId: "page-1" } } }).where(eq(schema.businesses.id, business.id));
    await publishPostJob(view.id);
    expect(fake.uploads.map((u) => u.platforms)).toEqual([["instagram"]]);
    const pinterest = (await targetsOf(view.id)).pinterest;
    expect([pinterest.status, pinterest.errorCode]).toEqual(["failed", "config_target_missing"]);
    expect(pinterest.errorMessage).toContain("Pinterest board");
  });

  it("a post keeps the mode it was created in: a real post is never handed to the simulation", async () => {
    const view = await postNow(["facebook"]);
    setSocialClient(null);
    delete process.env.UPLOAD_POST_API_KEY;
    resetEnvCache();
    const outcome = await publishPostJob(view.id);
    expect(outcome.deferredUntil).toBeTruthy();
    expect((await targetsOf(view.id)).facebook).toMatchObject({ status: "pending", requestId: null });
    expect((await postRow(view.id)).simulated).toBe(false);
  });
});

describe("replays the provider refused", () => {
  it("a rate limit or a closed circuit on the resend of a lost upload keeps its key for the next run", async () => {
    const view = await postNow(["facebook"]);
    fake.onUpload = async () => {
      throw refusal("network", { httpStatus: 0 });
    };
    await expect(publishPostJob(view.id)).rejects.toBeInstanceOf(UploadPostError);
    const [open] = await attemptsOf(view.id);

    // The resend is refused before it reaches the provider; whether the first send arrived is still unknown.
    fake.onStatus = async () => status("not_found", []);
    fake.onUpload = async () => {
      throw refusal("rate_limited", { httpStatus: 0, retryAt: new Date(Date.now() + MINUTE) });
    };
    await publishPostJob(view.id);
    fake.onUpload = async () => {
      throw refusal("circuit_open", { httpStatus: 0, retryAt: new Date(Date.now() + MINUTE) });
    };
    await publishPostJob(view.id);
    expect((await attemptsOf(view.id)).map((a) => [a.idempotencyKey, a.httpStatus])).toEqual([[open.idempotencyKey, null]]);

    fake.onUpload = accepted;
    await publishPostJob(view.id);
    expect(new Set(fake.uploads.map((u) => u.requestId))).toEqual(new Set([open.idempotencyKey]));
    expect((await targetsOf(view.id)).facebook.status).toBe("publishing");
  });

  it("a 2xx answer we cannot read keeps the attempt open and is resolved under the same key", async () => {
    const view = await postNow(["facebook"]);
    fake.onUpload = async () => {
      throw new UploadPostError({ operation: "upload photos", httpStatus: 200, errorCode: null, failure: "bad_response" });
    };
    const first = await publishPostJob(view.id);
    expect(first.deferredUntil).not.toBeNull();
    const [open] = await attemptsOf(view.id);
    expect(open.httpStatus).toBeNull();
    const target = (await targetsOf(view.id)).facebook;
    expect([target.status, target.errorCode]).toEqual(["pending", null]);

    // The provider did take it: the next run finds it by our own request id and uploads nothing.
    fake.onStatus = async () => status("running", []);
    fake.onUpload = accepted;
    await publishPostJob(view.id);
    expect(fake.uploads).toHaveLength(1);
    expect((await targetsOf(view.id)).facebook).toMatchObject({ status: "publishing", requestId: open.idempotencyKey });
  });
});

describe("webhooks and reads racing the hand-off", () => {
  it("an outcome read before the upload's answer is stored is not moved back to 'publishing'", async () => {
    const view = await postNow(["facebook"]);
    const answer = gate<SubmitOutcome>();
    fake.onUpload = () => answer.promise;
    const job = publishPostJob(view.id);
    await until(() => fake.uploads.length === 1);
    const [attempt] = await attemptsOf(view.id);

    await webhook({ request_id: attempt.idempotencyKey, external_id: attempt.externalId, platform: "facebook", result: { success: true } });
    fake.onStatus = async () => status("done", [result("facebook", "published")]);
    await syncPostJob(view.id);
    expect((await targetsOf(view.id)).facebook.status).toBe("published");

    answer.open({ kind: "accepted", httpStatus: 200, requestId: attempt.idempotencyKey, raw: {} });
    await job;
    expect((await targetsOf(view.id)).facebook).toMatchObject({ status: "published", requestId: attempt.idempotencyKey });
    expect((await postRow(view.id)).status).toBe("published");
  });

  it("two status reads racing a webhook settle on the newest outcome and keep one chain of reads", async () => {
    const view = await postNow(["facebook", "instagram"]);
    await publishPostJob(view.id);
    await clearJobs();
    const [attempt] = await attemptsOf(view.id);

    const firstRead = gate<NormalisedStatus>();
    let reads = 0;
    fake.onStatus = async () => {
      reads += 1;
      if (reads === 1) return firstRead.promise;
      return status("done", [result("facebook", "published"), result("instagram", "failed", { errorCode: "content_duplicate", retryClass: "fix_content" })]);
    };
    const older = syncPostJob(view.id);
    await until(() => reads === 1);
    await webhook({ request_id: attempt.requestId, external_id: attempt.externalId, platform: "facebook", result: { success: true } });
    await webhook({ request_id: attempt.requestId, external_id: attempt.externalId, platform: "instagram", result: { success: false } });
    await syncPostJob(view.id);
    // The older read was served the provider's cached in-progress answer and finishes last.
    firstRead.open(status("running", [result("facebook", "pending"), result("instagram", "pending")]));
    await older;

    const targets = await targetsOf(view.id);
    expect([targets.facebook.status, targets.instagram.status]).toEqual(["published", "failed"]);
    expect((await postRow(view.id)).status).toBe("partial");
    // Two webhooks collapsed into one queued read; a finished post queues nothing more.
    expect((await queuedJobs("post.sync", { postId: view.id })).length).toBeLessThanOrEqual(1);
  });
});

describe("giving up on a hand-off", () => {
  it("does not tell the contractor 'not sent' where an upload may have arrived", async () => {
    const view = await postNow(["facebook"]);
    fake.onUpload = async () => {
      throw refusal("network", { httpStatus: 0 });
    };
    await expect(publishPostJob(view.id)).rejects.toBeInstanceOf(UploadPostError);
    await markPostFailed(view.id, "gave up");
    const lost = (await targetsOf(view.id)).facebook;
    expect(lost.status).toBe("failed");
    expect(lost.errorMessage).toContain("cannot tell yet whether it went out");

    // Never sent at all (the provider refused before it): the plain "not sent" wording is right there.
    const other = await postNow(["instagram"]);
    fake.onUpload = async () => {
      throw refusal("rate_limited", { retryAt: new Date(Date.now() + MINUTE) });
    };
    await publishPostJob(other.id);
    await markPostFailed(other.id, "gave up");
    expect((await targetsOf(other.id)).instagram.errorMessage).toContain("was not sent");
  });
});
