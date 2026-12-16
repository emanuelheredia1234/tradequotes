import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { closeDb } from "@/server/db/client";
import type { Asset } from "@/server/db/schema";
import { resetRateLimits } from "@/server/security/rate-limit";
import { setSocialClient } from "@/server/social/client";
import { resetPlanCache } from "@/server/social/accounts";
import { publishPostJob, syncPostJob } from "@/server/social/publish";
import * as socialRoute from "@/app/api/app/social/route";
import * as connectRoute from "@/app/api/app/social/connect/route";
import * as syncRoute from "@/app/api/app/social/sync/route";
import * as targetsRoute from "@/app/api/app/social/targets/route";
import * as accountRoute from "@/app/api/app/social/accounts/[platform]/route";
import * as postsRoute from "@/app/api/app/posts/route";
import * as cancelRoute from "@/app/api/app/posts/[id]/cancel/route";
import * as retryRoute from "@/app/api/app/posts/[id]/retry/route";
import { FakeClient, connectedProfile, result } from "./fake-client";
import { accounts, createCreative, createTenant, params, postRow, request, type Tenant } from "./helpers";

const media = vi.hoisted(() => ({ jpeg: Buffer.alloc(0) }));

vi.mock("@/server/campaigns/render", () => ({
  ensureVariant: vi.fn(async (creative: { id: string; businessId: string }, format: string) => ({ id: `ast_${creative.id}_${format}`, businessId: creative.businessId, mime: "image/jpeg", storageKey: `k/${format}` }) as Partial<Asset>),
}));

vi.mock("@/server/media/assets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/media/assets")>();
  return { ...actual, readAsset: vi.fn(async () => media.jpeg) };
});

const none = params({});

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

let fake: FakeClient;
let acme: Tenant;
let other: Tenant;

beforeAll(async () => {
  media.jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#456" } }).jpeg().toBuffer();
});

beforeEach(async () => {
  resetRateLimits();
  resetPlanCache();
  fake = new FakeClient();
  setSocialClient(fake);
  acme = await createTenant("Acme Roofing", { accounts: accounts(["facebook", "instagram"]), targets: { facebookPageId: "acme-page" } });
  other = await createTenant("Other Co", { accounts: accounts(["facebook", "linkedin"]), targets: { facebookPageId: "other-page" } });
});

afterAll(async () => {
  setSocialClient(null);
  await closeDb();
});

describe("authentication", () => {
  it("every route refuses a request without a session", async () => {
    const answers = await Promise.all([
      socialRoute.GET(request("GET", "/api/app/social"), none),
      connectRoute.POST(request("POST", "/api/app/social/connect", { body: {} }), none),
      syncRoute.POST(request("POST", "/api/app/social/sync"), none),
      targetsRoute.GET(request("GET", "/api/app/social/targets"), none),
      targetsRoute.PUT(request("PUT", "/api/app/social/targets", { body: {} }), none),
      accountRoute.DELETE(request("DELETE", "/api/app/social/accounts/facebook"), params({ platform: "facebook" })),
      postsRoute.GET(request("GET", "/api/app/posts"), none),
      postsRoute.POST(request("POST", "/api/app/posts", { body: {} }), none),
      cancelRoute.POST(request("POST", "/api/app/posts/x/cancel"), params({ id: "x" })),
      retryRoute.POST(request("POST", "/api/app/posts/x/retry"), params({ id: "x" })),
    ]);
    expect(answers.map((r) => r.status)).toEqual(Array(10).fill(401));
  });

  it("refuses a cross-site write", async () => {
    const res = await connectRoute.POST(request("POST", "/api/app/social/connect", { cookie: acme.cookie, body: {}, headers: { origin: "https://evil.example" } }), none);
    expect(res.status).toBe(403);
  });
});

describe("tenant isolation", () => {
  it("the overview shows only the signed-in business's accounts", async () => {
    const res = await socialRoute.GET(request("GET", "/api/app/social", { cookie: acme.cookie }), none);
    const body = await json(res);
    expect(res.status).toBe(200);
    expect((body.accounts as { platform: string }[]).map((a) => a.platform)).toEqual(["facebook", "instagram"]);
    expect(body.targets).toEqual({ facebookPageId: "acme-page" });
    expect(body.live).toBe(true);
    expect(Object.keys(body.bioLinks as object)).toContain("instagram");
    const publishable = body.publishable as { image: { platform: string; publishable: boolean }[] };
    expect(publishable.image.filter((p) => p.publishable).map((p) => p.platform)).toEqual(["facebook", "instagram"]);
  });

  it("connect links, syncs, destination changes and disconnects act on the caller's own profile", async () => {
    const connect = await connectRoute.POST(request("POST", "/api/app/social/connect", { cookie: acme.cookie, body: { platform: "instagram" } }), none);
    expect(connect.status).toBe(200);
    expect(connect.headers.get("cache-control")).toBe("no-store");
    expect(await json(connect)).toEqual({ url: "https://connect.example.com/?token=secret-jwt" });
    expect(fake.connectInputs.map((c) => [c.profile, c.platforms])).toEqual([[acme.business.social.profile, ["instagram"]]]);
    expect(fake.connectInputs[0].redirectUrl).toBe("http://localhost:5000/app/settings/social?connected=1");

    fake.profile = connectedProfile([{ platform: "facebook" }, { platform: "tiktok" }]);
    fake.facebookPages = { options: [{ id: "acme-page", name: "Acme", pictureUrl: null }], selectedId: "acme-page" };
    const synced = await json(await syncRoute.POST(request("POST", "/api/app/social/sync", { cookie: acme.cookie }), none));
    expect((synced.accounts as { platform: string }[]).map((a) => a.platform)).toEqual(["facebook", "tiktok"]);
    const untouched = await json(await socialRoute.GET(request("GET", "/api/app/social", { cookie: other.cookie }), none));
    expect((untouched.accounts as { platform: string }[]).map((a) => a.platform)).toEqual(["facebook", "linkedin"]);

    // Another tenant's Page id is not on this account's list, so it is refused.
    const foreign = await targetsRoute.PUT(request("PUT", "/api/app/social/targets", { cookie: acme.cookie, body: { facebookPageId: "other-page" } }), none);
    expect(foreign.status).toBe(400);
    expect(fake.pins).toEqual([]);
    const own = await targetsRoute.PUT(request("PUT", "/api/app/social/targets", { cookie: acme.cookie, body: { facebookPageId: "acme-page" } }), none);
    expect(own.status).toBe(200);
    expect(fake.pins).toEqual([{ platform: "facebook", profile: acme.business.social.profile, id: "acme-page" }]);

    const choices = await json(await targetsRoute.GET(request("GET", "/api/app/social/targets", { cookie: acme.cookie }), none));
    expect((choices.choices as { platform: string; selectedId: string | null }[]).find((c) => c.platform === "facebook")?.selectedId).toBe("acme-page");

    const gone = await accountRoute.DELETE(request("DELETE", "/api/app/social/accounts/tiktok", { cookie: acme.cookie }), params({ platform: "tiktok" }));
    expect(gone.status).toBe(200);
    expect(fake.disconnects).toEqual([{ profile: acme.business.social.profile, platform: "tiktok" }]);
    const bad = await accountRoute.DELETE(request("DELETE", "/api/app/social/accounts/myspace", { cookie: acme.cookie }), params({ platform: "myspace" }));
    expect(bad.status).toBe(404);
  });

  it("posts: another business's ad cannot be posted and its posts cannot be seen, canceled or retried", async () => {
    const otherCreative = await createCreative(other.business);
    const steal = await postsRoute.POST(request("POST", "/api/app/posts", { cookie: acme.cookie, body: { creativeId: otherCreative.id, platforms: ["facebook"], scheduledAt: null } }), none);
    expect(steal.status).toBe(404);

    const created = await postsRoute.POST(
      request("POST", "/api/app/posts", { cookie: other.cookie, body: { creativeId: otherCreative.id, platforms: ["facebook"], scheduledAt: new Date(Date.now() + 86_400_000 * 3).toISOString() } }),
      none,
    );
    expect(created.status).toBe(200);
    const otherPost = (await json(created)).post as { id: string; status: string };
    expect(otherPost.status).toBe("scheduled");

    const listed = await json(await postsRoute.GET(request("GET", "/api/app/posts", { cookie: acme.cookie }), none));
    expect(listed.posts).toEqual([]);
    const cancel = await cancelRoute.POST(request("POST", `/api/app/posts/${otherPost.id}/cancel`, { cookie: acme.cookie }), params({ id: otherPost.id }));
    expect(cancel.status).toBe(404);
    const retry = await retryRoute.POST(request("POST", `/api/app/posts/${otherPost.id}/retry`, { cookie: acme.cookie }), params({ id: otherPost.id }));
    expect(retry.status).toBe(404);
    expect((await postRow(otherPost.id)).status).toBe("scheduled");

    const own = await cancelRoute.POST(request("POST", `/api/app/posts/${otherPost.id}/cancel`, { cookie: other.cookie }), params({ id: otherPost.id }));
    expect(await json(own)).toMatchObject({ canceled: true, post: { id: otherPost.id, status: "canceled" } });
  });

  it("validates the post body and the date range", async () => {
    const creative = await createCreative(acme.business);
    const badPlatform = await postsRoute.POST(request("POST", "/api/app/posts", { cookie: acme.cookie, body: { creativeId: creative.id, platforms: ["myspace"] } }), none);
    expect(badPlatform.status).toBe(400);
    const badDate = await postsRoute.POST(request("POST", "/api/app/posts", { cookie: acme.cookie, body: { creativeId: creative.id, platforms: ["facebook"], scheduledAt: "tomorrow" } }), none);
    expect(badDate.status).toBe(400);
    const badRange = await postsRoute.GET(request("GET", "/api/app/posts?from=yesterday", { cookie: acme.cookie }), none);
    expect(badRange.status).toBe(400);
  });

  it("retries through the route and never shows provider wording", async () => {
    const creative = await createCreative(acme.business);
    fake.onUpload = async (upload) => ({
      kind: "finished",
      httpStatus: 200,
      requestId: upload.requestId,
      raw: {},
      results: [result("facebook", "published"), result("instagram", "failed", { errorCode: "platform_unavailable", retryClass: "retry_later", errorText: "Meta said no for profile tq_secret" })],
    });
    const created = await json(await postsRoute.POST(request("POST", "/api/app/posts", { cookie: acme.cookie, body: { creativeId: creative.id, platforms: ["facebook", "instagram"] } }), none));
    const id = (created.post as { id: string }).id;
    await publishPostJob(id);
    const listed = await json(await postsRoute.GET(request("GET", "/api/app/posts", { cookie: acme.cookie }), none));
    expect(JSON.stringify(listed)).not.toContain("tq_secret");
    expect((listed.posts as { status: string; canRetry: boolean }[])[0]).toMatchObject({ status: "partial", canRetry: true });

    const retried = await retryRoute.POST(request("POST", `/api/app/posts/${id}/retry`, { cookie: acme.cookie }), params({ id }));
    expect(await json(retried)).toMatchObject({ retried: ["instagram"], post: { id, status: "publishing" } });
  });

  it("a provider outage reaches the contractor as our own message", async () => {
    fake.generateConnectUrl = async () => {
      const { UploadPostError } = await import("@/server/social/errors");
      throw new UploadPostError({ operation: "create connect link", httpStatus: 500, errorCode: null, failure: "server", body: { error: "internal: tq_other" } });
    };
    const res = await connectRoute.POST(request("POST", "/api/app/social/connect", { cookie: acme.cookie, body: {} }), none);
    expect(res.status).toBe(503);
    const body = await json(res);
    expect(JSON.stringify(body)).not.toContain("tq_other");
    expect((body.error as { message: string }).message).toContain("could not reach the publishing service");
  });
});

describe("simulated mode (no API key)", () => {
  it("offers demo accounts, posts without a real URL and flags everything as simulated", async () => {
    setSocialClient(null);
    const tenant = await createTenant("Demo Decks", { profile: null, accounts: [], targets: {}, syncedAt: null });
    const overview = await json(await socialRoute.GET(request("GET", "/api/app/social", { cookie: tenant.cookie }), none));
    expect(overview.live).toBe(false);
    const names = (overview.accounts as { platform: string; name: string }[]).map((a) => a.name);
    expect(names.length).toBe(5);
    expect(names.every((n) => n.startsWith("Demo "))).toBe(true);

    const connect = await json(await connectRoute.POST(request("POST", "/api/app/social/connect", { cookie: tenant.cookie, body: {} }), none));
    expect(String(connect.url)).toMatch(/^http:\/\/localhost:5000\/app\/settings\/social\?connected=1&simulated=1$/);

    const creative = await createCreative(tenant.business);
    const created = await json(await postsRoute.POST(request("POST", "/api/app/posts", { cookie: tenant.cookie, body: { creativeId: creative.id, platforms: ["facebook", "instagram", "google_business"] } }), none));
    const id = (created.post as { id: string }).id;
    await publishPostJob(id);
    await syncPostJob(id);
    const post = await postRow(id);
    expect(post.simulated).toBe(true);
    expect(post.status).toBe("published");
    expect(post.results.every((r) => r.url === null)).toBe(true);

    const listed = await json(await postsRoute.GET(request("GET", "/api/app/posts", { cookie: tenant.cookie }), none));
    expect((listed.posts as { simulated: boolean }[])[0].simulated).toBe(true);
  });

  it("scheduled simulated posts publish at their time, still without URLs", async () => {
    setSocialClient(null);
    const tenant = await createTenant("Demo Gutters", { profile: null, accounts: [], targets: {}, syncedAt: null });
    await socialRoute.GET(request("GET", "/api/app/social", { cookie: tenant.cookie }), none);
    const creative = await createCreative(tenant.business);
    const due = new Date(Date.now() + 3 * 60 * 60_000);
    const created = await json(await postsRoute.POST(request("POST", "/api/app/posts", { cookie: tenant.cookie, body: { creativeId: creative.id, platforms: ["facebook"], scheduledAt: due.toISOString() } }), none));
    const id = (created.post as { id: string }).id;
    await publishPostJob(id);
    expect((await postRow(id)).status).toBe("scheduled");
    vi.useFakeTimers({ toFake: ["Date"], now: due.getTime() + 2 * 60_000 });
    try {
      await syncPostJob(id);
    } finally {
      vi.useRealTimers();
    }
    const post = await postRow(id);
    expect([post.status, post.simulated, post.results[0].url]).toEqual(["published", true, null]);
  });
});
