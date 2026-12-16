import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { closeDb, getDb, schema } from "@/server/db/client";
import { getBusiness } from "@/server/businesses/service";
import { resetEnvCache } from "@/server/env";
import { resetRateLimits } from "@/server/security/rate-limit";
import { setSocialClient } from "@/server/social/client";
import { createPost, publishPostJob } from "@/server/social/publish";
import { WEBHOOK_PROVIDER } from "@/server/social/webhook";
import type { Business, Post } from "@/server/db/schema";
import { POST } from "@/app/api/webhooks/upload-post/route";
import { FakeClient } from "./fake-client";
import { ORIGIN, accounts, clearJobs, createCreative, createTenant, queuedJobs } from "./helpers";

const SECRET = "whsec_test_secret";

let business: Business;
let other: Business;
let post: Pick<Post, "id">;
let delivery = 0;

beforeAll(async () => {
  setSocialClient(new FakeClient());
  business = (await createTenant("Acme Roofing", { accounts: accounts(["facebook", "instagram"]), targets: { facebookPageId: "page-1" } })).business;
  other = (await createTenant("Other Co", { accounts: accounts(["facebook"]), targets: { facebookPageId: "page-2" } })).business;
  const creative = await createCreative(business);
  post = await createPost(business, { creativeId: creative.id, platforms: ["facebook", "instagram"], scheduledAt: null });
  // The fake client accepts the upload for background processing under our own request id.
  await publishPostJob(post.id);
});

beforeEach(async () => {
  process.env.UPLOAD_POST_WEBHOOK_SECRET = SECRET;
  resetEnvCache();
  resetRateLimits();
  await clearJobs();
});

afterEach(() => {
  delete process.env.UPLOAD_POST_WEBHOOK_SECRET;
  resetEnvCache();
});

afterAll(async () => {
  setSocialClient(null);
  await closeDb();
});

function sign(body: string, timestamp: number, secret = SECRET): string {
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

interface Delivery {
  payload: Record<string, unknown>;
  timestamp?: number;
  signature?: string;
  id?: string;
  tamper?: (body: string) => string;
}

async function deliver(d: Delivery): Promise<{ status: number; body: Record<string, unknown> }> {
  const body = JSON.stringify(d.payload);
  const timestamp = d.timestamp ?? Math.floor(Date.now() / 1000);
  delivery += 1;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "Upload-Post-Webhooks/1.0",
    "x-upload-post-timestamp": String(timestamp),
    "x-upload-post-signature": d.signature ?? sign(body, timestamp),
    "x-upload-post-delivery": d.id ?? `dlv_${delivery}_${Date.now()}`,
    "x-upload-post-event": String(d.payload.event ?? ""),
    "x-upload-post-attempt": "1",
  };
  const sent = d.tamper ? d.tamper(body) : body;
  const res = await POST(new NextRequest(ORIGIN + "/api/webhooks/upload-post", { method: "POST", headers, body: sent }), { params: Promise.resolve({}) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function requestIdOf(): Promise<string> {
  const db = await getDb();
  const [target] = await db.select().from(schema.postTargets).where(eq(schema.postTargets.postId, post.id));
  if (!target.requestId) throw new Error("post was not handed off");
  return target.requestId;
}

async function uploadCompleted(extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return {
    event: "upload_completed",
    request_id: await requestIdOf(),
    external_id: `${post.id}:1:portrait`,
    user_email: "operator@example.com",
    profile_username: business.social.profile,
    platform: "instagram",
    media_type: "photo",
    result: { success: true, url: "https://www.instagram.com/p/C1/", post_id: "1", error: null },
    created_at: "2026-12-16T10:00:00.000000",
    ...extra,
  };
}

describe("signature", () => {
  it("accepts a correctly signed delivery and queues one status read", async () => {
    const res = await deliver({ payload: await uploadCompleted() });
    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect(await queuedJobs("post.sync", { postId: post.id })).toHaveLength(1);
  });

  it("rejects a tampered body", async () => {
    const res = await deliver({ payload: await uploadCompleted(), tamper: (body) => body.replace("instagram", "facebook") });
    expect(res.status).toBe(401);
    expect(await queuedJobs("post.sync", { postId: post.id })).toHaveLength(0);
  });

  it("rejects a signature made with another secret, and a missing one", async () => {
    const payload = await uploadCompleted();
    const ts = Math.floor(Date.now() / 1000);
    expect((await deliver({ payload, signature: sign(JSON.stringify(payload), ts, "whsec_wrong"), timestamp: ts })).status).toBe(401);
    expect((await deliver({ payload, signature: "" })).status).toBe(401);
    expect((await deliver({ payload, signature: "sha256=zz" })).status).toBe(401);
  });

  it("rejects a stale timestamp even with a valid signature", async () => {
    const res = await deliver({ payload: await uploadCompleted(), timestamp: Math.floor(Date.now() / 1000) - 600 });
    expect(res.status).toBe(400);
    expect(await queuedJobs("post.sync", { postId: post.id })).toHaveLength(0);
  });

  it("answers 503 and processes nothing when no secret is configured", async () => {
    delete process.env.UPLOAD_POST_WEBHOOK_SECRET;
    resetEnvCache();
    const res = await deliver({ payload: await uploadCompleted() });
    expect(res.status).toBe(503);
    expect(await queuedJobs("post.sync", { postId: post.id })).toHaveLength(0);
  });
});

describe("processing", () => {
  it("handles a delivery id once, however often it is retried", async () => {
    const payload = await uploadCompleted();
    const first = await deliver({ payload, id: "dlv_repeat" });
    await clearJobs();
    const again = await deliver({ payload, id: "dlv_repeat" });
    expect(first.status).toBe(200);
    expect(again).toEqual({ status: 200, body: { ok: true, duplicate: true } });
    expect(await queuedJobs("post.sync", { postId: post.id })).toHaveLength(0);
    const db = await getDb();
    const rows = await db.select().from(schema.webhookEvents).where(eq(schema.webhookEvents.externalId, "dlv_repeat"));
    expect(rows).toHaveLength(1);
    expect(rows[0].provider).toBe(WEBHOOK_PROVIDER);
    expect(rows[0].processedAt).not.toBeNull();
    // The operator's email is not kept.
    expect(JSON.stringify(rows[0].payload)).not.toContain("operator@example.com");
  });

  it("finds the post by the scheduled job's ids too, and accepts dotted event names", async () => {
    const res = await deliver({ payload: { ...(await uploadCompleted()), event: "upload.completed", external_id: undefined } });
    expect(res.status).toBe(200);
    expect(await queuedJobs("post.sync", { postId: post.id })).toHaveLength(1);
  });

  it("ignores a delivery whose profile does not own the post", async () => {
    const res = await deliver({ payload: await uploadCompleted({ profile_username: other.social.profile }) });
    expect(res.status).toBe(200);
    expect(await queuedJobs("post.sync", { postId: post.id })).toHaveLength(0);
  });

  it("acknowledges unknown posts, profiles and events without doing anything", async () => {
    expect((await deliver({ payload: { event: "upload_completed", request_id: "not-ours", profile_username: "tqdev_someone" } })).status).toBe(200);
    expect((await deliver({ payload: { event: "social_account_connected", platform: "x", profile_username: "tqdev_someone" } })).status).toBe(200);
    expect((await deliver({ payload: { event: "comment_received", profile_username: business.social.profile } })).status).toBe(200);
    const db = await getDb();
    expect(await db.select().from(schema.jobs).where(eq(schema.jobs.status, "queued"))).toHaveLength(0);
  });

  it("re-reads the accounts of the business that owns the profile, and flags a reconnect at once", async () => {
    const res = await deliver({
      payload: {
        event: "social_account_reauth_required",
        user_email: "operator@example.com",
        platform: "instagram",
        account_name: "acme",
        status: "reauth_required",
        profile_username: business.social.profile,
        reason: "token_refresh_threshold_exceeded",
        created_at: "2026-12-16T10:00:00.000000",
      },
    });
    expect(res.status).toBe(200);
    expect(await queuedJobs("social.sync", { businessId: business.id })).toHaveLength(1);
    expect(await queuedJobs("social.sync", { businessId: other.id })).toHaveLength(0);
    const fresh = await getBusiness(business.id);
    expect(fresh?.social.accounts.find((a) => a.platform === "instagram")?.healthy).toBe(false);
    expect((await getBusiness(other.id))?.social.accounts.every((a) => a.healthy)).toBe(true);
  });

  it("rejects bodies that are not JSON objects", async () => {
    const ts = Math.floor(Date.now() / 1000);
    const res = await POST(
      new NextRequest(ORIGIN + "/api/webhooks/upload-post", {
        method: "POST",
        headers: { "x-upload-post-timestamp": String(ts), "x-upload-post-signature": "sha256=" + createHmac("sha256", SECRET).update(`${ts}.[1]`).digest("hex"), "x-upload-post-delivery": "dlv_array" },
        body: "[1]",
      }),
      { params: Promise.resolve({}) },
    );
    expect(res.status).toBe(400);
  });
});
