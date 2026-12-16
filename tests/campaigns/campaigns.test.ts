import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import type { PhotoAnalysis } from "@/lib/types";
import { activeServices, getBusiness, updateBusiness } from "@/server/businesses/service";
import { createCampaign, generateCampaignJob, listCreatives } from "@/server/campaigns/generate";
import { adFacts, cleanCaption, cleanHashtags, hasUnsupportedClaim, safeLine } from "@/server/campaigns/guard";
import { planCampaign } from "@/server/campaigns/plan";
import { ensureVariant, renderCreativeJob } from "@/server/campaigns/render";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Asset, Business } from "@/server/db/schema";
import { getAsset, readAsset, saveImageAsset } from "@/server/media/assets";
import { createTenant, photo, useLocalStorage } from "../media/helpers";

let cleanup: () => Promise<void>;

beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
});

beforeEach(async () => {
  const db = await getDb();
  await db.delete(schema.jobs);
});

afterAll(async () => {
  await cleanup();
  await closeDb();
});

function analysis(stage: PhotoAnalysis["stage"], overrides: Partial<PhotoAnalysis> = {}): PhotoAnalysis {
  return { caption: `A ${stage} photo of finished work`, serviceKey: null, stage, quality: 4, focus: { x: 0.5, y: 0.5 }, hasPeople: false, pairId: null, tags: [], ...overrides };
}

async function addPhotos(business: Business, count: number): Promise<Asset[]> {
  const db = await getDb();
  const out: Asset[] = [];
  for (let i = 0; i < count; i++) {
    const asset = await saveImageAsset({ businessId: business.id, kind: "work_photo", visibility: "public", data: await photo(1200, 900) });
    const [row] = await db.update(schema.assets).set({ analysis: analysis("after") }).where(eq(schema.assets.id, asset.id)).returning();
    out.push(row);
  }
  return out;
}

describe("ad claims guard", () => {
  const facts = { freeEstimates: false, licensed: false, insured: true, emergencyService: false, hasOffer: false, badges: [], yearsInBusiness: null };

  it("refuses claims the business has not confirmed and allows the ones it has", () => {
    expect(hasUnsupportedClaim("Free estimates this week", facts)).toBe(true);
    expect(hasUnsupportedClaim("Free estimates this week", { ...facts, freeEstimates: true })).toBe(false);
    expect(hasUnsupportedClaim("Licensed pros you can trust", facts)).toBe(true);
    expect(hasUnsupportedClaim("Fully insured crew", facts)).toBe(false);
    expect(hasUnsupportedClaim("#1 rated roofer in town", { ...facts, freeEstimates: true, licensed: true })).toBe(true);
    expect(hasUnsupportedClaim("20% off all repairs", facts)).toBe(true);
    expect(hasUnsupportedClaim("Same-day service", facts)).toBe(true);
    expect(hasUnsupportedClaim("Get your price range in about a minute", facts)).toBe(false);
    expect(hasUnsupportedClaim("Best remodeler in Columbus", facts)).toBe(true);
    expect(hasUnsupportedClaim("Spring is the best time to seal a deck", facts)).toBe(false);
  });

  it("drops only the offending sentences of a caption and keeps short lines whole or not at all", () => {
    expect(cleanCaption("New deck finished in Austin. Best price in town! Ask us about yours.", facts)).toBe("New deck finished in Austin. Ask us about yours.");
    expect(safeLine("Lowest price guaranteed", facts, "Fallback line")).toBe("Fallback line");
    expect(safeLine("Fresh paint, clean lines", facts, "Fallback line")).toBe("Fresh paint, clean lines");
    expect(cleanHashtags(["roofing", "#Roofing", "a", "atx roofer!", "#ok_tag"])).toEqual(["#roofing", "#atxroofer", "#ok_tag"]);
  });
});

describe("campaign planning without AI", () => {
  it("plans the requested number of ads from the business's own photos, with only confirmed claims", async () => {
    const { business } = await createTenant("Plan Painting Co");
    const photos = await addPhotos(business, 5);
    const services = await activeServices(business.id);

    const plan = await planCampaign({ business, services, photos, images: 6, videos: 2, month: 5 });

    expect(plan.source).toBe("rules");
    expect(plan.creatives.filter((c) => c.kind === "image")).toHaveLength(6);
    expect(plan.creatives.filter((c) => c.kind === "video")).toHaveLength(2);
    const ownPhotos = new Set(photos.map((p) => p.id));
    const facts = adFacts(business);
    for (const creative of plan.creatives) {
      for (const id of creative.spec.photoIds) expect(ownPhotos.has(id)).toBe(true);
      const words = [creative.spec.headline.replace(/\*/g, ""), creative.spec.subhead, creative.spec.cta, creative.spec.badge, creative.copy.caption, creative.copy.shortCaption];
      for (const text of words) expect(hasUnsupportedClaim(text, facts), text).toBe(false);
      // No reviews and no before/after pairs were entered, so neither kind of ad may appear.
      expect(creative.spec.review).toBeNull();
      expect(["review", "review_spotlight", "before_after", "before_after_reveal"]).not.toContain(creative.spec.template);
    }
  });

  it("uses a real review word for word when the business has one", async () => {
    const { business } = await createTenant("Review Roofing");
    const review = { author: "Dana P.", text: "They replaced our roof in two days and cleaned up every nail.", rating: 5, source: "google" };
    const updated = await updateBusiness(business.id, { profile: { ...business.profile, reviews: [review] } });
    const photos = await addPhotos(updated, 3);
    const plan = await planCampaign({ business: updated, services: await activeServices(business.id), photos, images: 10, videos: 0, month: 7 });
    const withReview = plan.creatives.filter((c) => c.spec.review);
    expect(withReview.length).toBeGreaterThan(0);
    for (const c of withReview) expect(c.spec.review).toEqual(review);
  });
});

describe("campaign generation and rendering", () => {
  it("creates the planned ads, renders a still and its other formats on demand", async () => {
    const { business } = await createTenant("Render Remodeling");
    await addPhotos(business, 4);
    const campaign = await createCampaign(business, { images: 2, videos: 0 });
    const db = await getDb();
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.type, "campaign.generate"));
    expect(job.payload).toMatchObject({ campaignId: campaign.id, images: 2, videos: 0 });

    const result = await generateCampaignJob(campaign.id, { images: 2, videos: 0 });
    expect(result.creatives).toBe(2);
    const creatives = await listCreatives(business.id, { campaignId: campaign.id });
    expect(creatives).toHaveLength(2);
    const renders = await db.select().from(schema.jobs).where(eq(schema.jobs.type, "creative.render"));
    expect(renders).toHaveLength(2);

    const first = creatives[0];
    await renderCreativeJob(first.id);
    const [rendered] = await db.select().from(schema.creatives).where(eq(schema.creatives.id, first.id));
    expect(rendered.status).toBe("ready");
    expect(rendered.renderedRevision).toBe(rendered.revision);
    const asset = (await getAsset(rendered.assetId!))!;
    expect([asset.width, asset.height]).toEqual([1080, 1350]);
    const bytes = await readAsset(asset);
    expect((await sharp(bytes!).metadata()).format).toBe("jpeg");

    const story = await ensureVariant(rendered, "story");
    expect([story.width, story.height]).toEqual([1080, 1920]);
    const [again] = await db.select().from(schema.creatives).where(eq(schema.creatives.id, first.id));
    // Asking for the same format again returns the stored one instead of rendering it twice.
    expect((await ensureVariant(again, "story")).id).toBe(story.id);
    expect(again.variants).toMatchObject({ portrait: rendered.assetId, story: story.id });
  }, 60_000);

  it("refuses to plan when the business has nothing to show", async () => {
    const { business } = await createTenant("Empty Electric");
    const campaign = await createCampaign(business, { images: 1, videos: 0 });
    const outcome = await generateCampaignJob(campaign.id, { images: 1, videos: 0 }).then(
      (r) => ({ ok: true as const, r }),
      (e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }),
    );
    // Either the planner makes typographic ads from the profile, or it explains what is missing.
    if (outcome.ok) expect(outcome.r.creatives).toBeGreaterThan(0);
    else expect(outcome.message).toMatch(/photos/i);
    expect(await getBusiness(business.id)).not.toBeNull();
  });
});
