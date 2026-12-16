import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Asset, Business } from "@/server/db/schema";
import { getBusiness } from "@/server/businesses/service";
import { setSocialClient } from "@/server/social/client";
import { UploadPostError } from "@/server/social/errors";
import { cancelPost, createPost, listPosts, markPostFailed, publishPostJob, retryPost, syncPostJob } from "@/server/social/publish";
import { resetPlanCache } from "@/server/social/accounts";
import { FakeClient, result, status } from "./fake-client";
import { accounts, attemptsOf, clearJobs, createCreative, createTenant, postRow, queuedJobs, targetsOf } from "./helpers";

const media = vi.hoisted(() => ({ assets: new Map<string, unknown>(), jpeg: Buffer.alloc(0) }));

// Rendering is the creative engine's job; here a variant is a stored JPEG that already exists.
vi.mock("@/server/campaigns/render", () => ({
  ensureVariant: vi.fn(async (creative: { id: string; businessId: string }, format: string) => ({ id: `ast_${creative.id}_${format}`, businessId: creative.businessId, mime: "image/jpeg", storageKey: `k/${format}` })),
}));

vi.mock("@/server/media/assets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/media/assets")>();
  return {
    ...actual,
    getAsset: vi.fn(async (id: string) => media.assets.get(id) ?? null),
    readAsset: vi.fn(async (asset: { storageKey: string }) => (asset.storageKey === "missing" ? null : media.jpeg)),
  };
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let fake: FakeClient;
let business: Business;

async function connect(platforms: Parameters<typeof accounts>[0]): Promise<Business> {
  const tenant = await createTenant("Acme Roofing", {
    accounts: accounts(platforms),
    targets: { facebookPageId: "page-1", googleBusinessLocationId: "locations/1", pinterestBoardId: "board-1" },
  });
  return tenant.business;
}

beforeEach(async () => {
  media.jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#888" } }).jpeg().toBuffer();
  fake = new FakeClient();
  setSocialClient(fake);
  resetPlanCache();
  await clearJobs();
  business = await connect(["facebook", "instagram", "google_business", "tiktok", "youtube", "linkedin"]);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  setSocialClient(null);
  await closeDb();
});

/** Moves the clock without touching timers (the database and the job queue keep real ones). */
function at(time: number): void {
  vi.useFakeTimers({ toFake: ["Date"], now: time });
}

describe("post now", () => {
  it("hands each rendition to the provider once, then reads the outcome per platform", async () => {
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook", "instagram", "google_business"], scheduledAt: null });
    expect(view.status).toBe("scheduled");

    const targets = await targetsOf(view.id);
    expect(Object.fromEntries(Object.values(targets).map((t) => [t.platform, t.mediaGroup]))).toEqual({ facebook: "portrait", instagram: "portrait", google_business: "landscape" });
    expect(Object.values(targets).every((t) => t.linkCode)).toBe(true);
    const publishJobs = await queuedJobs("post.publish", { postId: view.id });
    expect(publishJobs).toHaveLength(1);
    expect(publishJobs[0].runAt.getTime()).toBeLessThanOrEqual(Date.now());

    await publishPostJob(view.id);
    expect(fake.uploads.map((u) => [u.kind, u.platforms])).toEqual([
      ["photos", ["facebook", "instagram"]],
      ["photos", ["google_business"]],
    ]);
    const [portrait, landscape] = fake.uploads;
    const attempts = await attemptsOf(view.id);
    expect(attempts.map((a) => [a.mediaGroup, a.externalId, a.idempotencyKey === (a.mediaGroup === "portrait" ? portrait : landscape).requestId])).toEqual([
      ["portrait", `${view.id}:1:portrait`, true],
      ["landscape", `${view.id}:1:landscape`, true],
    ]);
    expect(portrait).toMatchObject({ profile: business.social.profile, externalId: `${view.id}:1:portrait`, scheduledAt: null });
    expect(portrait.fields).toMatchObject({ facebook_page_id: "page-1" });
    expect(portrait.fields.facebook_first_comment).toContain(`/l/${targets.facebook.linkCode}`);
    expect(landscape.fields).toMatchObject({ gbp_location_id: "locations/1", gbp_cta_type: "BOOK", gbp_cta_url: expect.stringContaining(`/l/${targets.google_business.linkCode}`) });

    expect((await postRow(view.id)).status).toBe("publishing");
    const sync = await queuedJobs("post.sync", { postId: view.id });
    expect(sync).toHaveLength(1);
    expect(sync[0].runAt.getTime() - Date.now()).toBeGreaterThan(10_000);
    expect(sync[0].runAt.getTime() - Date.now()).toBeLessThanOrEqual(15_000);

    fake.onStatus = async (ref) => {
      const id = "requestId" in ref ? ref.requestId : "";
      return id === portrait.requestId ? status("done", [result("facebook", "published"), result("instagram", "published")]) : status("done", [result("google_business", "published")]);
    };
    await clearJobs();
    await syncPostJob(view.id);
    const post = await postRow(view.id);
    expect(post.status).toBe("published");
    expect(post.publishedAt).not.toBeNull();
    expect(post.finishedAt).not.toBeNull();
    expect(post.results.map((r) => [r.platform, r.status, r.url])).toEqual([
      ["facebook", "published", "https://example.com/facebook/1"],
      ["google_business", "published", "https://example.com/google_business/1"],
      ["instagram", "published", "https://example.com/instagram/1"],
    ]);
    expect(await queuedJobs("post.sync", { postId: view.id })).toHaveLength(0);
  });

  it("is idempotent when the hand-off job runs twice", async () => {
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: null });
    await publishPostJob(view.id);
    await publishPostJob(view.id);
    expect(fake.uploads).toHaveLength(1);
    expect(await attemptsOf(view.id)).toHaveLength(1);
  });

  it("keeps reading while the provider is busy and stops at the ceiling with 'unknown'", async () => {
    const start = Date.now();
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: null });
    await publishPostJob(view.id);
    await clearJobs();

    fake.onStatus = async () => status("running", [result("facebook", "pending")]);
    at(start + 30_000);
    const first = await syncPostJob(view.id);
    expect(first.nextReadAt).toBeTruthy();
    expect((await postRow(view.id)).status).toBe("publishing");
    expect(await queuedJobs("post.sync", { postId: view.id })).toHaveLength(1);

    await clearJobs();
    at(start + 25 * HOUR);
    await syncPostJob(view.id);
    const targets = await targetsOf(view.id);
    expect(targets.facebook.status).toBe("unknown");
    expect(targets.facebook.errorMessage).toContain("Check your Facebook account");
    expect((await postRow(view.id)).status).toBe("failed");
    expect(await queuedJobs("post.sync", { postId: view.id })).toHaveLength(0);
  });
});

describe("scheduled posts", () => {
  it("stay with us until 24 hours before, then wait at the provider with a job id", async () => {
    const now = Date.now();
    const due = new Date(now + 3 * 24 * HOUR);
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook", "linkedin"], scheduledAt: due });
    const [job] = await queuedJobs("post.publish", { postId: view.id });
    expect(job.runAt.toISOString()).toBe(new Date(due.getTime() - 24 * HOUR).toISOString());

    // Woken early (a duplicate job): nothing is sent.
    await publishPostJob(view.id);
    expect(fake.uploads).toHaveLength(0);

    await clearJobs();
    at(due.getTime() - 24 * HOUR);
    fake.onUpload = async () => ({ kind: "scheduled", httpStatus: 202, jobId: "job-77", requestId: null, scheduledFor: due, raw: {} });
    await publishPostJob(view.id);
    expect(fake.uploads[0].scheduledAt?.toISOString()).toBe(due.toISOString());
    const post = await postRow(view.id);
    expect([post.status, post.handoffState]).toEqual(["scheduled", "accepted"]);
    expect(Object.values(await targetsOf(view.id)).map((t) => [t.status, t.jobId])).toEqual([
      ["pending", "job-77"],
      ["pending", "job-77"],
    ]);
    const [read] = await queuedJobs("post.sync", { postId: view.id });
    expect(read.runAt.toISOString()).toBe(new Date(due.getTime() + 2 * MINUTE).toISOString());

    at(due.getTime() + 2 * MINUTE);
    fake.onStatus = async () => status("done", [result("facebook", "published"), result("linkedin", "published")], { jobId: "job-77" });
    await syncPostJob(view.id);
    expect(fake.statusReads).toEqual([{ jobId: "job-77" }]);
    expect((await postRow(view.id)).status).toBe("published");
  });

  it("refuses a time in the past and platforms that cannot take the ad", async () => {
    const creative = await createCreative(business);
    await expect(createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: new Date(Date.now() - MINUTE) })).rejects.toMatchObject({ status: 400 });
    await expect(createPost(business, { creativeId: creative.id, platforms: ["pinterest"], scheduledAt: null })).rejects.toMatchObject({ status: 400 });
    // YouTube only takes video.
    await expect(createPost(business, { creativeId: creative.id, platforms: ["youtube"], scheduledAt: null })).rejects.toMatchObject({ status: 400 });
    const rendering = await createCreative(business, { status: "rendering" });
    await expect(createPost(business, { creativeId: rendering.id, platforms: ["facebook"], scheduledAt: null })).rejects.toMatchObject({ status: 409 });
  });
});

describe("partial failure and reconnect", () => {
  it("stores our own message per platform, flags the dead connection and re-reads the accounts", async () => {
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook", "instagram"], scheduledAt: null });
    fake.onUpload = async (upload) => ({
      kind: "finished",
      httpStatus: 200,
      requestId: upload.requestId,
      raw: {},
      results: [
        result("facebook", "published"),
        result("instagram", "failed", { errorCode: "account_reauth_required", retryClass: "reconnect", errorText: "Your Instagram session expired. Go to Manage Users on upload-post.com, profile tq_other." }),
      ],
    });
    await publishPostJob(view.id);

    const post = await postRow(view.id);
    expect(post.status).toBe("partial");
    const instagram = post.results.find((r) => r.platform === "instagram");
    expect(instagram).toMatchObject({ status: "failed", action: "reconnect" });
    expect(instagram?.error).toContain("Reconnect Instagram");
    expect(JSON.stringify(post.results)).not.toMatch(/Manage Users|upload-post|tq_other/);
    expect(post.error).toBe("Not published to Instagram.");

    const fresh = await getBusiness(business.id);
    expect(fresh?.social.accounts.find((a) => a.platform === "instagram")?.healthy).toBe(false);
    expect(await queuedJobs("social.sync", { businessId: business.id })).toHaveLength(1);
  });

  it("sends the rest when the provider refuses one platform for the plan", async () => {
    const video = await createCreative(business, { kind: "video", assetId: "ast_video1" });
    media.assets.set("ast_video1", { id: "ast_video1", businessId: business.id, mime: "video/mp4", storageKey: "v" } as Partial<Asset>);
    const view = await createPost(business, { creativeId: video.id, platforms: ["tiktok", "youtube"], scheduledAt: null });
    let calls = 0;
    fake.onUpload = async (upload) => {
      calls += 1;
      if (calls === 1) throw new UploadPostError({ operation: "upload video", httpStatus: 403, errorCode: null, failure: "plan_required" });
      return { kind: "accepted", httpStatus: 200, requestId: upload.requestId, raw: {} };
    };
    await publishPostJob(view.id);
    expect(fake.uploads.map((u) => u.platforms)).toEqual([["tiktok", "youtube"], ["youtube"]]);
    expect(fake.uploads[0].requestId).not.toBe(fake.uploads[1].requestId);
    const targets = await targetsOf(view.id);
    expect([targets.tiktok.status, targets.tiktok.errorCode]).toEqual(["failed", "plan_required"]);
    expect(targets.youtube.status).toBe("publishing");
    expect(fake.uploads[1].fields).toMatchObject({ privacyStatus: "public", youtube_title: expect.any(String) });
  });
});

describe("lost responses", () => {
  it("replays the same request with the same idempotency key after a timeout", async () => {
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: null });
    fake.onUpload = async () => {
      throw new UploadPostError({ operation: "upload photos", httpStatus: 0, errorCode: null, failure: "network" });
    };
    await expect(publishPostJob(view.id)).rejects.toBeInstanceOf(UploadPostError);
    const [open] = await attemptsOf(view.id);
    expect(open.httpStatus).toBeNull();
    expect((await postRow(view.id)).handoffState).toBe("none");

    // The provider never registered it: send again, under the same key.
    fake.onStatus = async () => status("not_found", []);
    fake.onUpload = async (upload) => ({ kind: "accepted", httpStatus: 200, requestId: upload.requestId, raw: {} });
    await publishPostJob(view.id);
    expect(fake.statusReads).toEqual([{ requestId: open.idempotencyKey }]);
    expect(fake.uploads.map((u) => u.requestId)).toEqual([open.idempotencyKey, open.idempotencyKey]);
    expect(await attemptsOf(view.id)).toHaveLength(1);
    expect((await targetsOf(view.id)).facebook.requestId).toBe(open.idempotencyKey);
  });

  it("does not upload again when the lost request did arrive", async () => {
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: null });
    fake.onUpload = async () => {
      throw new UploadPostError({ operation: "upload photos", httpStatus: 504, errorCode: null, failure: "server" });
    };
    await expect(publishPostJob(view.id)).rejects.toBeInstanceOf(UploadPostError);
    fake.onStatus = async () => status("running", []);
    await publishPostJob(view.id);
    expect(fake.uploads).toHaveLength(1);
    const target = (await targetsOf(view.id)).facebook;
    expect([target.status, target.requestId]).toEqual(["publishing", fake.uploads[0].requestId]);
  });

  it("marks what never left as failed when the hand-off job gives up", async () => {
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: null });
    await markPostFailed(view.id, "upload photos failed (no response)");
    const post = await postRow(view.id);
    expect(post.status).toBe("failed");
    expect(post.results[0].error).toContain("could not reach the publishing service");
  });
});

describe("cancel", () => {
  it("before hand-off is a local change", async () => {
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: new Date(Date.now() + 3 * 24 * HOUR) });
    expect(await cancelPost(business, view.id)).toEqual({ canceled: true });
    expect(fake.cancels).toEqual([]);
    expect((await postRow(view.id)).status).toBe("canceled");
    expect(await publishPostJob(view.id)).toEqual({ skipped: "post is canceled" });
    expect(fake.uploads).toHaveLength(0);
  });

  it("after hand-off deletes the provider's job, and reports when it is too late", async () => {
    const creative = await createCreative(business);
    const due = new Date(Date.now() + 2 * HOUR);
    fake.onUpload = async () => ({ kind: "scheduled", httpStatus: 202, jobId: "job-c1", requestId: null, scheduledFor: due, raw: {} });
    const first = await createPost(business, { creativeId: creative.id, platforms: ["facebook", "instagram"], scheduledAt: due });
    await publishPostJob(first.id);
    expect(await cancelPost(business, first.id)).toEqual({ canceled: true });
    expect(fake.cancels).toEqual(["job-c1"]);
    expect((await postRow(first.id)).status).toBe("canceled");

    fake.onUpload = async () => ({ kind: "scheduled", httpStatus: 202, jobId: "job-c2", requestId: null, scheduledFor: due, raw: {} });
    fake.onCancel = async () => ({ kind: "too_late" });
    const second = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: due });
    await publishPostJob(second.id);
    expect(await cancelPost(business, second.id)).toEqual({ canceled: false, tooLateFor: ["facebook"] });
    expect((await postRow(second.id)).status).toBe("publishing");
  });

  it("is refused once the post has gone out", async () => {
    const creative = await createCreative(business);
    fake.onUpload = async (upload) => ({ kind: "finished", httpStatus: 200, requestId: upload.requestId, raw: {}, results: [result("facebook", "published")] });
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: null });
    await publishPostJob(view.id);
    await expect(cancelPost(business, view.id)).rejects.toMatchObject({ status: 409 });
  });
});

describe("retry", () => {
  it("asks the provider to retry the failed platform and follows the new request", async () => {
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook", "instagram"], scheduledAt: null });
    fake.onUpload = async (upload) => ({
      kind: "finished",
      httpStatus: 200,
      requestId: upload.requestId,
      raw: {},
      results: [result("facebook", "published"), result("instagram", "failed", { errorCode: "platform_unavailable", retryClass: "retry_later" })],
    });
    await publishPostJob(view.id);
    const original = fake.uploads[0].requestId;
    expect((await postRow(view.id)).status).toBe("partial");

    await clearJobs();
    expect(await retryPost(business, view.id)).toEqual({ retried: ["instagram"], needsCheck: [] });
    expect(fake.retries).toEqual([{ requestId: original }]);
    const targets = await targetsOf(view.id);
    expect([targets.instagram.status, targets.instagram.requestId, targets.instagram.retryCount]).toEqual(["publishing", "retry-request", 1]);
    expect(targets.facebook.status).toBe("published");
    expect((await attemptsOf(view.id)).map((a) => a.kind)).toEqual(["initial", "retry"]);
    expect(await queuedJobs("post.sync", { postId: view.id })).toHaveLength(1);

    fake.onStatus = async () => status("done", [result("instagram", "published")]);
    await syncPostJob(view.id);
    expect((await postRow(view.id)).status).toBe("published");
  });

  it("will not retry a request whose outcome on another platform is unknown", async () => {
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook", "instagram"], scheduledAt: null });
    fake.onUpload = async (upload) => ({
      kind: "finished",
      httpStatus: 200,
      requestId: upload.requestId,
      raw: {},
      results: [result("facebook", "failed", { errorCode: "upload_interrupted", retryClass: "check_account" }), result("instagram", "failed", { errorCode: "platform_unavailable", retryClass: "retry_later" })],
    });
    await publishPostJob(view.id);
    expect((await targetsOf(view.id)).facebook.status).toBe("unknown");
    await expect(retryPost(business, view.id)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Check your Facebook account") });
    expect(fake.retries).toEqual([]);
  });

  it("uploads again from our own copy when the provider no longer has the media", async () => {
    const creative = await createCreative(business);
    const view = await createPost(business, { creativeId: creative.id, platforms: ["facebook"], scheduledAt: null });
    fake.onUpload = async (upload) => ({ kind: "finished", httpStatus: 200, requestId: upload.requestId, raw: {}, results: [result("facebook", "failed", { errorCode: "platform_unavailable", retryClass: "retry_later" })] });
    await publishPostJob(view.id);
    fake.onRetry = async () => ({ kind: "media_expired" });
    await clearJobs();
    expect(await retryPost(business, view.id)).toEqual({ retried: ["facebook"], needsCheck: [] });
    expect(await queuedJobs("post.publish", { postId: view.id })).toHaveLength(1);
    fake.onUpload = async (upload) => ({ kind: "accepted", httpStatus: 200, requestId: upload.requestId, raw: {} });
    await publishPostJob(view.id);
    expect(fake.uploads).toHaveLength(2);
    expect(fake.uploads[1].requestId).not.toBe(fake.uploads[0].requestId);
    expect((await attemptsOf(view.id)).map((a) => a.kind)).toEqual(["initial", "resubmit"]);
  });
});

describe("TikTok", () => {
  it("re-reads a published post whose address TikTok has not released yet", async () => {
    const start = Date.now();
    const video = await createCreative(business, { kind: "video", assetId: "ast_video2" });
    media.assets.set("ast_video2", { id: "ast_video2", businessId: business.id, mime: "video/mp4", storageKey: "v" } as Partial<Asset>);
    const view = await createPost(business, { creativeId: video.id, platforms: ["tiktok"], scheduledAt: null });
    expect(fake.uploads).toHaveLength(0);
    await publishPostJob(view.id);
    expect(fake.uploads[0].fields).toMatchObject({ post_mode: "DIRECT_POST", disable_inbox_fallback: "true" });
    await clearJobs();
    fake.onStatus = async () => status("done", [result("tiktok", "published", { postUrl: null, postId: "temp-publish-id" })]);
    await syncPostJob(view.id);
    expect((await postRow(view.id)).status).toBe("published");
    const [again] = await queuedJobs("post.sync", { postId: view.id });
    expect(again.runAt.getTime() - start).toBeGreaterThan(55 * MINUTE);
    expect(again.runAt.getTime() - start).toBeLessThan(65 * MINUTE);

    at(again.runAt.getTime());
    fake.onStatus = async () => status("done", [result("tiktok", "published", { postUrl: "https://www.tiktok.com/@acme/video/1" })]);
    await syncPostJob(view.id);
    expect((await targetsOf(view.id)).tiktok.postUrl).toBe("https://www.tiktok.com/@acme/video/1");
  });
});

describe("listing", () => {
  it("lists a business's own posts in a range and nobody else's", async () => {
    const other = await connect(["facebook"]);
    const mine = await createPost(business, { creativeId: (await createCreative(business)).id, platforms: ["facebook"], scheduledAt: new Date(Date.now() + 5 * HOUR) });
    await createPost(other, { creativeId: (await createCreative(other)).id, platforms: ["facebook"], scheduledAt: new Date(Date.now() + 5 * HOUR) });
    const listed = await listPosts(business, { from: new Date(Date.now() + 4 * HOUR), to: new Date(Date.now() + 6 * HOUR) });
    expect(listed.map((p) => p.id)).toEqual([mine.id]);
    expect(listed[0]).toMatchObject({ canCancel: true, canRetry: false, simulated: false });
    expect(await listPosts(business, { from: new Date(Date.now() + 6 * HOUR) })).toEqual([]);
    const db = await getDb();
    const rows = await db.select().from(schema.posts).where(eq(schema.posts.businessId, other.id));
    expect(rows).toHaveLength(1);
  });
});
