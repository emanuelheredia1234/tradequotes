import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { AdDetail, AdsOverview, CampaignCard, PublishOptions } from "@/lib/dto/ads";
import { activeServices } from "@/server/businesses/service";
import { adFacts } from "@/server/campaigns/guard";
import { adDetail, explainClaim, hashtagWords } from "@/server/campaigns/dashboard";
import { renderCreativeJob } from "@/server/campaigns/render";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Creative } from "@/server/db/schema";
import { resetRateLimits } from "@/server/security/rate-limit";
import { createPost } from "@/server/social/publish";
import * as campaignsRoute from "@/app/api/app/campaigns/route";
import * as campaignRoute from "@/app/api/app/campaigns/[id]/route";
import * as creativeRoute from "@/app/api/app/creatives/[id]/route";
import * as variantRoute from "@/app/api/app/creatives/[id]/variant/route";
import * as optionsRoute from "@/app/api/app/creatives/[id]/publish-options/route";
import * as cancelRoute from "@/app/api/app/posts/[id]/cancel/route";
import { createTenant, useLocalStorage, type Tenant } from "../media/helpers";
import { addPhotos, connect, creativeRow, queuedRenders, readyCampaign, send, setProfile } from "./helpers";

let cleanup: () => Promise<void>;
let acme: Tenant;
let rival: Tenant;
let still: Creative;
let campaignId: string;

beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
  acme = await createTenant("Acme Remodeling");
  rival = await createTenant("Rival Renovations");
  await addPhotos(acme.business, 4);
  const ready = await readyCampaign(acme.business, 2);
  campaignId = ready.campaignId;
  still = ready.creatives[0];
}, 120_000);

beforeEach(async () => {
  resetRateLimits();
  // Render jobs are run by hand here; queued rows left from earlier steps would blur what each test queued.
  const db = await getDb();
  await db.update(schema.jobs).set({ status: "succeeded" }).where(eq(schema.jobs.status, "queued"));
});

afterAll(async () => {
  await closeDb();
  await cleanup();
});

const ad = (id: string) => ({ params: { id } });

describe("campaigns", () => {
  it("lists the latest campaigns with their ads, newest first, with render progress", async () => {
    const res = await send<{ overview: AdsOverview }>(campaignsRoute.GET, "GET", "/api/app/campaigns", { cookie: acme.cookie });
    expect(res.status).toBe(200);
    const { overview } = res.data;
    expect(overview.campaigns[0].id).toBe(campaignId);
    expect(overview.campaigns[0].status).toBe("ready");
    expect(overview.campaigns[0].progress).toMatchObject({ total: 2, ready: 2, failed: 0, pct: 100 });
    expect(overview.campaigns[0].ads.every((a) => a.thumbUrl?.startsWith("/m/") && a.mediaUrl?.startsWith("/m/"))).toBe(true);
    expect(overview.photoCount).toBe(4);
    expect(overview.busy).toBe(false);
  });

  it("starts a campaign, follows it through planning and rendering, and refuses a second one meanwhile", async () => {
    const tenant = await createTenant("Fresh Flooring");
    await addPhotos(tenant.business, 2);
    const [service] = await activeServices(tenant.business.id);

    const created = await send<{ campaign: CampaignCard }>(campaignsRoute.POST, "POST", "/api/app/campaigns", { cookie: tenant.cookie, body: { images: 1, videos: 0, serviceId: service.id } });
    expect(created.status).toBe(200);
    const campaign = created.data.campaign;
    expect(campaign).toMatchObject({ status: "planning", name: `${service.name} ads` });
    expect(campaign.progress.pct).toBeLessThan(20);

    const again = await send(campaignsRoute.POST, "POST", "/api/app/campaigns", { cookie: tenant.cookie, body: { images: 1, videos: 0 } });
    expect(again.status).toBe(409);

    const { generateCampaignJob } = await import("@/server/campaigns/generate");
    await generateCampaignJob(campaign.id, { images: 1, videos: 0 });
    const rendering = await send<{ campaign: CampaignCard }>(campaignRoute.GET, "GET", `/api/app/campaigns/${campaign.id}`, { cookie: tenant.cookie, ...ad(campaign.id) });
    expect(rendering.data.campaign.status).toBe("rendering");
    expect(rendering.data.campaign.ads).toHaveLength(1);
    expect(rendering.data.campaign.progress.step).toBe("Making ad 1 of 1");

    await renderCreativeJob(rendering.data.campaign.ads[0].id);
    const done = await send<{ campaign: CampaignCard }>(campaignRoute.GET, "GET", `/api/app/campaigns/${campaign.id}`, { cookie: tenant.cookie, ...ad(campaign.id) });
    expect(done.data.campaign).toMatchObject({ status: "ready", progress: { pct: 100, ready: 1 } });
  }, 60_000);

  it("validates the request: counts within limits, and only the business's own services", async () => {
    const tooMany = await send(campaignsRoute.POST, "POST", "/api/app/campaigns", { cookie: rival.cookie, body: { images: 13, videos: 0 } });
    expect(tooMany.status).toBe(400);
    expect(tooMany.error?.fields?.images).toMatch(/at most 12/);

    const [acmeService] = await activeServices(acme.business.id);
    const foreign = await send(campaignsRoute.POST, "POST", "/api/app/campaigns", { cookie: rival.cookie, body: { images: 1, videos: 0, serviceId: acmeService.id } });
    expect(foreign.status).toBe(400);
    expect(foreign.error?.fields?.serviceId).toBe("Choose one of your services.");

    const unknown = await send(campaignsRoute.POST, "POST", "/api/app/campaigns", { cookie: rival.cookie, body: { images: 1, videos: 0, budget: 100 } });
    expect(unknown.status).toBe(400);
  });

  it("never shows one business another's campaigns", async () => {
    const list = await send<{ overview: AdsOverview }>(campaignsRoute.GET, "GET", "/api/app/campaigns", { cookie: rival.cookie });
    expect(list.data.overview.campaigns.map((c) => c.id)).not.toContain(campaignId);
    const one = await send(campaignRoute.GET, "GET", `/api/app/campaigns/${campaignId}`, { cookie: rival.cookie, ...ad(campaignId) });
    expect(one.status).toBe(404);
  });
});

describe("editing the words", () => {
  it("refuses a claim the business has not confirmed, with a plain reason, and accepts it once confirmed", async () => {
    const before = await creativeRow(still.id);
    const refused = await send(creativeRoute.PATCH, "PATCH", `/api/app/creatives/${still.id}`, { cookie: acme.cookie, body: { headline: "*Free* estimates this week" }, ...ad(still.id) });
    expect(refused.status).toBe(400);
    expect(refused.error?.fields?.headline).toMatch(/does not say estimates are free/);
    expect((await creativeRow(still.id)).spec.headline).toBe(before.spec.headline);

    const best = await send(creativeRoute.PATCH, "PATCH", `/api/app/creatives/${still.id}`, { cookie: acme.cookie, body: { caption: "The best contractor in town. Call us." }, ...ad(still.id) });
    expect(best.status).toBe(400);
    expect(best.error?.fields?.caption).toMatch(/cannot state prices/);

    const tags = await send(creativeRoute.PATCH, "PATCH", `/api/app/creatives/${still.id}`, { cookie: acme.cookie, body: { hashtags: ["free_estimates"] }, ...ad(still.id) });
    expect(tags.status).toBe(400);
    expect(tags.error?.fields?.hashtags).toMatch(/free/);

    acme.business = await setProfile(acme.business, { freeEstimates: true });
    const allowed = await send<{ ad: AdDetail }>(creativeRoute.PATCH, "PATCH", `/api/app/creatives/${still.id}`, { cookie: acme.cookie, body: { headline: "*Free* estimates this week" }, ...ad(still.id) });
    expect(allowed.status).toBe(200);
    expect(allowed.data.ad.text.headline).toBe("*Free* estimates this week");
    await renderCreativeJob(still.id);
    acme.business = await setProfile(acme.business, { freeEstimates: false });
  });

  it("explains each kind of unconfirmed claim", () => {
    const facts = adFacts(acme.business);
    expect(explainClaim("Licensed pros", facts)).toMatch(/licensed/);
    expect(explainClaim("Same-day service", facts)).toMatch(/emergency service/);
    expect(explainClaim("Lifetime warranty on every job", facts)).toMatch(/Guarantees and warranties/);
    expect(explainClaim("Over 20 years of experience", facts)).toMatch(/how long you have been in business/);
    expect(explainClaim("$99 gutter cleaning", facts)).toMatch(/cannot state prices/);
  });

  it("re-renders after a change to the picture: the revision goes up and a render is queued", async () => {
    const before = await creativeRow(still.id);
    const res = await send<{ ad: AdDetail }>(creativeRoute.PATCH, "PATCH", `/api/app/creatives/${still.id}`, {
      cookie: acme.cookie,
      body: { headline: "  Kitchens   built to last ", subhead: "See your price range online.", cta: "Get my estimate", badge: "" },
      ...ad(still.id),
    });
    expect(res.status).toBe(200);
    expect(res.data.ad).toMatchObject({ status: "queued", updating: true, approved: false });
    expect(res.data.ad.text.headline).toBe("Kitchens built to last");
    const after = await creativeRow(still.id);
    expect(after.revision).toBe(before.revision + 1);
    expect(after.spec.headline).toBe("Kitchens built to last");
    expect(await queuedRenders(still.id)).toHaveLength(1);

    await renderCreativeJob(still.id);
    const rendered = await creativeRow(still.id);
    expect(rendered).toMatchObject({ status: "ready", renderedRevision: after.revision });
  }, 30_000);

  it("saves post text without a re-render and keeps the short text in step", async () => {
    const before = await creativeRow(still.id);
    const caption = "We rebuilt this kitchen around the family's old table. Ask us about yours.";
    const res = await send<{ ad: AdDetail }>(creativeRoute.PATCH, "PATCH", `/api/app/creatives/${still.id}`, { cookie: acme.cookie, body: { caption, hashtags: ["#Kitchens", "remodel", "kitchens"] }, ...ad(still.id) });
    expect(res.status).toBe(200);
    const after = await creativeRow(still.id);
    expect(after.revision).toBe(before.revision);
    expect(after.status).toBe("ready");
    expect(after.copy).toMatchObject({ caption, hashtags: ["#Kitchens", "#remodel"], shortCaption: caption });
    expect(await queuedRenders(still.id)).toHaveLength(0);
  });

  it("enforces length limits, hashtag rules and known fields", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ headline: "x".repeat(61) }, "headline"],
      [{ cta: "y".repeat(25) }, "cta"],
      [{ headline: "   " }, "headline"],
      [{ caption: "z".repeat(1501) }, "caption"],
      [{ hashtags: ["two words"] }, "hashtags.0"],
      [{ hashtags: ["a1", "b2", "c3", "d4", "e5", "f6", "g7", "h8"] }, "hashtags"],
    ];
    for (const [body, field] of cases) {
      const res = await send(creativeRoute.PATCH, "PATCH", `/api/app/creatives/${still.id}`, { cookie: acme.cookie, body, ...ad(still.id) });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.error?.fields?.[field], JSON.stringify(body)).toBeTruthy();
    }
    const unknown = await send(creativeRoute.PATCH, "PATCH", `/api/app/creatives/${still.id}`, { cookie: acme.cookie, body: { template: "offer" }, ...ad(still.id) });
    expect(unknown.status).toBe(400);
  });
});

describe("words that try to slip past the checks", () => {
  const patch = (body: Record<string, unknown>) => send(creativeRoute.PATCH, "PATCH", `/api/app/creatives/${still.id}`, { cookie: acme.cookie, body, ...ad(still.id) });

  it("folds look-alike and invisible characters before judging a claim", async () => {
    const before = await creativeRow(still.id);
    for (const headline of ["ｆｒｅｅ kitchen estimates", "Fr\u200bee kitchen estimates", "Lic\u00adensed kitchen pros"]) {
      const res = await patch({ headline });
      expect(res.status, headline).toBe(400);
      expect(res.error?.fields?.headline, headline).toBeTruthy();
    }
    const caption = await patch({ caption: "Book now. ｆｒｅｅ quotes all week." });
    expect(caption.status).toBe(400);
    expect((await creativeRow(still.id)).spec.headline).toBe(before.spec.headline);
  });

  it("reads hashtags as the words in them, so a run-together claim is refused", async () => {
    expect(hashtagWords("#FreeEstimates")).toBe("Free Estimates");
    expect(hashtagWords("#50PercentOff")).toBe("50 Percent Off");
    expect(hashtagWords("#HVACRepair")).toBe("HVAC Repair");
    for (const tag of ["#FreeEstimates", "#LicensedPros", "#50PercentOff", "#SameDayService"]) {
      const res = await patch({ hashtags: [tag] });
      expect(res.status, tag).toBe(400);
      expect(res.error?.fields?.hashtags, tag).toBeTruthy();
    }
    const fine = await patch({ hashtags: ["#KitchenRemodel", "#ColumbusOH"] });
    expect(fine.status).toBe(200);
  });

  it("keeps emoji off the picture but allows them in the post text, and stores markup as plain text", async () => {
    const emoji = await patch({ cta: "Get a quote 👉" });
    expect(emoji.status).toBe(400);
    expect(emoji.error?.fields?.cta).toMatch(/Emoji/);

    const caption = "New kitchen 🔨 <b>done</b> & <script>alert(1)</script>. Ask us about yours.";
    const ok = await patch({ caption });
    expect(ok.status).toBe(200);
    expect((await creativeRow(still.id)).copy.caption).toBe(caption);
  });

  it("refuses a headline that is only highlight marks or has a word too long to fit", async () => {
    const stars = await patch({ headline: "** *" });
    expect(stars.status).toBe(400);
    expect(stars.error?.fields?.headline).toMatch(/needs a headline/);
    const long = await patch({ headline: "Supercalifragilisticexpialidocious kitchens" });
    expect(long.status).toBe(400);
    expect(long.error?.fields?.headline).toMatch(/at most 20 letters/);
  });
});

describe("formats", () => {
  it("renders a format on first request and returns the stored one after that", async () => {
    const first = await send<{ variant: { url: string; width: number; height: number } }>(variantRoute.POST, "POST", `/api/app/creatives/${still.id}/variant?format=story`, { cookie: acme.cookie, ...ad(still.id) });
    expect(first.status).toBe(200);
    expect(first.data.variant).toMatchObject({ width: 1080, height: 1920 });
    const second = await send<{ variant: { url: string } }>(variantRoute.POST, "POST", `/api/app/creatives/${still.id}/variant?format=story`, { cookie: acme.cookie, ...ad(still.id) });
    expect(second.data.variant.url).toBe(first.data.variant.url);

    const detail = await send<{ ad: AdDetail }>(creativeRoute.GET, "GET", `/api/app/creatives/${still.id}`, { cookie: acme.cookie, ...ad(still.id) });
    expect(detail.data.ad.formats.find((f) => f.format === "story")?.url).toBe(first.data.variant.url);
    expect(detail.data.ad.formats.find((f) => f.format === "pin")?.url).toBeNull();
  }, 30_000);

  it("makes one picture for two requests of the same shape at once", async () => {
    const [a, b] = await Promise.all([
      send<{ variant: { url: string; revision: number } }>(variantRoute.POST, "POST", `/api/app/creatives/${still.id}/variant?format=square`, { cookie: acme.cookie, ...ad(still.id) }),
      send<{ variant: { url: string; revision: number } }>(variantRoute.POST, "POST", `/api/app/creatives/${still.id}/variant?format=square`, { cookie: acme.cookie, ...ad(still.id) }),
    ]);
    expect(a.status).toBe(200);
    expect(b.data.variant.url).toBe(a.data.variant.url);
    const row = await creativeRow(still.id);
    expect(a.data.variant.revision).toBe(row.revision);
    expect(a.data.variant.url).toContain(row.variants.square as string);
  }, 30_000);

  it("refuses format values that try to reach other files", async () => {
    for (const format of ["../../etc/passwd", "portrait/../story", "__proto__", "constructor", "PORTRAIT", "story%00"]) {
      const res = await send(variantRoute.POST, "POST", `/api/app/creatives/${still.id}/variant?format=${encodeURIComponent(format)}`, { cookie: acme.cookie, ...ad(still.id) });
      expect(res.status, format).toBe(400);
    }
  });

  it("refuses unknown formats, videos and ads that are not ready", async () => {
    const bad = await send(variantRoute.POST, "POST", `/api/app/creatives/${still.id}/variant?format=banner`, { cookie: acme.cookie, ...ad(still.id) });
    expect(bad.status).toBe(400);
    const missing = await send(variantRoute.POST, "POST", `/api/app/creatives/${still.id}/variant`, { cookie: acme.cookie, ...ad(still.id) });
    expect(missing.status).toBe(400);

    const db = await getDb();
    const [video] = await db.update(schema.creatives).set({ kind: "video" }).where(eq(schema.creatives.id, still.id)).returning();
    const res = await send(variantRoute.POST, "POST", `/api/app/creatives/${video.id}/variant?format=square`, { cookie: acme.cookie, ...ad(video.id) });
    expect(res.status).toBe(400);
    await db.update(schema.creatives).set({ kind: "image", status: "queued" }).where(eq(schema.creatives.id, still.id));
    const busy = await send(variantRoute.POST, "POST", `/api/app/creatives/${still.id}/variant?format=square`, { cookie: acme.cookie, ...ad(still.id) });
    expect(busy.status).toBe(409);
    await db.update(schema.creatives).set({ status: "ready" }).where(eq(schema.creatives.id, still.id));
  });
});

describe("approve and archive", () => {
  it("approves a ready ad, archives it out of the gallery and restores it", async () => {
    const id = still.id;
    const approved = await send<{ ad: AdDetail }>(creativeRoute.POST, "POST", `/api/app/creatives/${id}`, { cookie: acme.cookie, body: { action: "approve" }, ...ad(id) });
    expect(approved.data.ad.approved).toBe(true);

    const archived = await send<{ ad: AdDetail }>(creativeRoute.POST, "POST", `/api/app/creatives/${id}`, { cookie: acme.cookie, body: { action: "archive" }, ...ad(id) });
    expect(archived.data.ad.archived).toBe(true);
    const overview = await send<{ overview: AdsOverview }>(campaignsRoute.GET, "GET", "/api/app/campaigns", { cookie: acme.cookie });
    expect(overview.data.overview.campaigns.flatMap((c) => c.ads.map((a) => a.id))).not.toContain(id);
    expect(overview.data.overview.archivedCount).toBe(1);

    const edit = await send(creativeRoute.PATCH, "PATCH", `/api/app/creatives/${id}`, { cookie: acme.cookie, body: { cta: "Book a visit" }, ...ad(id) });
    expect(edit.status).toBe(409);

    const restored = await send<{ ad: AdDetail }>(creativeRoute.POST, "POST", `/api/app/creatives/${id}`, { cookie: acme.cookie, body: { action: "unarchive" }, ...ad(id) });
    expect(restored.data.ad.archived).toBe(false);
  });

  it("does not approve an ad that is still being made", async () => {
    const db = await getDb();
    await db.update(schema.creatives).set({ status: "rendering" }).where(eq(schema.creatives.id, still.id));
    const res = await send(creativeRoute.POST, "POST", `/api/app/creatives/${still.id}`, { cookie: acme.cookie, body: { action: "approve" }, ...ad(still.id) });
    expect(res.status).toBe(409);
    await db.update(schema.creatives).set({ status: "ready" }).where(eq(schema.creatives.id, still.id));
    const bad = await send(creativeRoute.POST, "POST", `/api/app/creatives/${still.id}`, { cookie: acme.cookie, body: { action: "delete" }, ...ad(still.id) });
    expect(bad.status).toBe(400);
  });
});

describe("publish options", () => {
  it("lists every platform with why it cannot be used, previews the text per platform and suggests a free day", async () => {
    acme.business = await connect(acme.business, ["facebook", "instagram", "pinterest"], { facebookPageId: "demo-page" });
    const tomorrowEvening = new Date(Date.now() + 26 * 3600_000);
    await createPost(acme.business, { creativeId: still.id, platforms: ["facebook"], scheduledAt: tomorrowEvening });

    const res = await send<{ options: PublishOptions }>(optionsRoute.GET, "GET", `/api/app/creatives/${still.id}/publish-options`, { cookie: acme.cookie, ...ad(still.id) });
    expect(res.status).toBe(200);
    const { options } = res.data;
    expect(options.live).toBe(false);
    const byPlatform = Object.fromEntries(options.platforms.map((p) => [p.platform, p]));
    expect(byPlatform.facebook).toMatchObject({ publishable: true, account: "@facebook_demo" });
    expect(byPlatform.pinterest).toMatchObject({ publishable: false, fixHref: "/app/settings/social" });
    expect(byPlatform.pinterest.message).toMatch(/Pinterest board/);
    expect(byPlatform.youtube).toMatchObject({ publishable: false, fixHref: null });
    expect(byPlatform.tiktok).toMatchObject({ publishable: false, fixHref: "/app/settings/social" });

    expect(options.previews.facebook?.firstComment).toContain(options.linkPlaceholder);
    expect(options.previews.facebook?.placement).toMatch(/first comment/);
    expect(options.previews.instagram?.text).not.toContain(options.linkPlaceholder);
    expect(options.previews.instagram?.placement).toMatch(/link in your profile/);
    expect(options.previews.pinterest).toBeUndefined();

    const suggested = new Date(`${options.suggested.date}T${options.suggested.time}:00`);
    expect(options.suggested.time).toBe("18:00");
    expect(options.suggested.date > options.today || suggested.getTime() > Date.now()).toBe(true);
    const postDay = new Intl.DateTimeFormat("en-CA", { timeZone: acme.business.timezone }).format(tomorrowEvening);
    expect(options.suggested.date).not.toBe(postDay);
  });

  it("names the year of a post scheduled into another year, and never shows links of simulated posts", async () => {
    acme.business = await connect(acme.business, ["facebook", "instagram"], { facebookPageId: "demo-page" });
    const nextYear = new Date(Date.now() + 300 * 24 * 3600_000);
    const post = await createPost(acme.business, { creativeId: still.id, platforms: ["instagram"], scheduledAt: nextYear });
    const db = await getDb();
    await db
      .update(schema.posts)
      .set({ results: [{ platform: "instagram", status: "published", url: "https://instagram.example/p/fake", postId: "x", error: null, action: null }] })
      .where(eq(schema.posts.id, post.id));
    const detail = await adDetail(acme.business, still.id);
    const summary = detail.posts.find((p) => p.id === post.id);
    const year = new Intl.DateTimeFormat("en-US", { timeZone: acme.business.timezone, year: "numeric" }).format(nextYear);
    const thisYear = new Intl.DateTimeFormat("en-US", { timeZone: acme.business.timezone, year: "numeric" }).format(new Date());
    if (year !== thisYear) expect(summary?.whenLabel).toContain(year);
    expect(summary?.simulated).toBe(true);
    expect(summary?.results.every((r) => r.url === null)).toBe(true);
    expect(detail.revision).toBeGreaterThan(0);
  });

  it("is not offered for an ad that is still being made", async () => {
    const db = await getDb();
    await db.update(schema.creatives).set({ status: "queued" }).where(eq(schema.creatives.id, still.id));
    const res = await send(optionsRoute.GET, "GET", `/api/app/creatives/${still.id}/publish-options`, { cookie: acme.cookie, ...ad(still.id) });
    expect(res.status).toBe(409);
    await db.update(schema.creatives).set({ status: "ready" }).where(eq(schema.creatives.id, still.id));
  });
});

describe("tenant isolation and sign-in", () => {
  it("answers 404 to another business on every ad route and changes nothing", async () => {
    const before = await creativeRow(still.id);
    const id = still.id;
    const replies = [
      await send(creativeRoute.GET, "GET", `/api/app/creatives/${id}`, { cookie: rival.cookie, ...ad(id) }),
      await send(creativeRoute.PATCH, "PATCH", `/api/app/creatives/${id}`, { cookie: rival.cookie, body: { headline: "Taken over" }, ...ad(id) }),
      await send(creativeRoute.POST, "POST", `/api/app/creatives/${id}`, { cookie: rival.cookie, body: { action: "archive" }, ...ad(id) }),
      await send(variantRoute.POST, "POST", `/api/app/creatives/${id}/variant?format=pin`, { cookie: rival.cookie, ...ad(id) }),
      await send(optionsRoute.GET, "GET", `/api/app/creatives/${id}/publish-options`, { cookie: rival.cookie, ...ad(id) }),
      await send(campaignRoute.GET, "GET", `/api/app/campaigns/${campaignId}`, { cookie: rival.cookie, ...ad(campaignId) }),
    ];
    for (const reply of replies) expect(reply.status).toBe(404);
    const after = await creativeRow(id);
    expect(after.spec.headline).toBe(before.spec.headline);
    expect(after.archivedAt).toBeNull();
    expect(after.variants.pin).toBeUndefined();
  });

  it("never lists or cancels another business's posts", async () => {
    acme.business = await connect(acme.business, ["facebook", "instagram"], { facebookPageId: "demo-page" });
    const post = await createPost(acme.business, { creativeId: still.id, platforms: ["instagram"], scheduledAt: new Date(Date.now() + 48 * 3600_000) });
    const cancel = await send(cancelRoute.POST, "POST", `/api/app/posts/${post.id}/cancel`, { cookie: rival.cookie, params: { id: post.id } });
    expect(cancel.status).toBe(404);
    const db = await getDb();
    const [row] = await db.select().from(schema.posts).where(eq(schema.posts.id, post.id));
    expect(row.status).toBe("scheduled");
    // The rival's own ads never carry the other business's posts.
    const rivalReady = await readyCampaign(rival.business, 1);
    const detail = await adDetail(rival.business, rivalReady.creatives[0].id);
    expect(detail.posts).toHaveLength(0);
  }, 60_000);

  it("requires a signed-in contractor and a same-origin request", async () => {
    const id = still.id;
    expect((await send(campaignsRoute.GET, "GET", "/api/app/campaigns")).status).toBe(401);
    expect((await send(campaignsRoute.POST, "POST", "/api/app/campaigns", { body: { images: 1, videos: 0 } })).status).toBe(401);
    expect((await send(creativeRoute.GET, "GET", `/api/app/creatives/${id}`, ad(id))).status).toBe(401);
    expect((await send(variantRoute.POST, "POST", `/api/app/creatives/${id}/variant?format=pin`, ad(id))).status).toBe(401);
    expect((await send(optionsRoute.GET, "GET", `/api/app/creatives/${id}/publish-options`, ad(id))).status).toBe(401);
    expect((await send(campaignRoute.GET, "GET", `/api/app/campaigns/${campaignId}`, ad(campaignId))).status).toBe(401);

    const { NextRequest } = await import("next/server");
    const crossSite = new NextRequest(`http://localhost:5000/api/app/creatives/${id}`, {
      method: "POST",
      headers: { cookie: acme.cookie, origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ action: "archive" }),
    });
    const res = await creativeRoute.POST(crossSite, { params: Promise.resolve({ id }) });
    expect(res.status).toBe(403);
  });
});
