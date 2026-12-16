import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as dismissRoute } from "@/app/api/app/onboarding/dismiss/route";
import { POST as detailsRoute } from "@/app/api/app/onboarding/details/route";
import { GET as photosRoute } from "@/app/api/app/onboarding/photos/route";
import { GET as statusRoute } from "@/app/api/app/onboarding/status/route";
import { POST as stepRoute } from "@/app/api/app/onboarding/step/route";
import { POST as websiteRoute } from "@/app/api/app/onboarding/website/route";
import type { OnboardingStatus, SetupPhotos, SetupProgress, WebsiteSaveBody } from "@/components/onboarding/types";
import { getBusiness, updateBusiness } from "@/server/businesses/service";
import { closeDb, getDb, schema } from "@/server/db/client";
import { saveImageAsset } from "@/server/media/assets";
import { confirmedClaims, markStepDone, setupProgress } from "@/server/onboarding/progress";
import { newId } from "@/lib/ids";
import type { ProfileSuggestions } from "@/lib/types";
import { createTenant, photo, useLocalStorage, type Tenant } from "../media/helpers";
import { request, resetAll } from "./helpers";

let cleanup: () => Promise<void>;
beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
});
beforeEach(resetAll);
afterAll(async () => {
  await cleanup();
  await closeDb();
});

const suggestions = (over: Partial<ProfileSuggestions> = {}): ProfileSuggestions => ({
  licensed: true,
  insured: true,
  freeEstimates: true,
  emergencyService: false,
  licenseNumber: "ROC 123456",
  yearsInBusiness: 12,
  rating: { value: 4.9, count: 37, source: "website" },
  offers: [{ title: "10% off gutter guards", details: "Through spring", expires: null }],
  badges: ["Licensed & Insured", "Free Estimates"],
  foundAt: new Date().toISOString(),
  ...over,
});

function facts(tenant: Tenant, over: Partial<WebsiteSaveBody["facts"]> = {}): WebsiteSaveBody["facts"] {
  return {
    name: tenant.business.name,
    websiteUrl: "",
    phone: "",
    email: tenant.user.email,
    addressLine: "",
    city: "",
    region: "",
    postalCode: "",
    serviceAreas: [],
    about: "",
    ...over,
  };
}

async function campaign(businessId: string) {
  const db = await getDb();
  await db.insert(schema.campaigns).values({ id: newId("cmp"), businessId, name: "First ads", status: "ready" });
}

describe("setup progress", () => {
  it("reads steps from the data and counts only the steps that are not optional", async () => {
    const t = await createTenant("Progress Plumbing");
    let progress = await setupProgress(t.business);
    expect(progress.doneCount).toBe(0);
    expect(progress.totalCount).toBe(6);
    expect(progress.nextStep).toBe("website");
    expect(progress.finished).toBe(false);

    await saveImageAsset({ businessId: t.business.id, kind: "work_photo", visibility: "public", data: await photo(), originalName: "deck.jpg" });
    await markStepDone(t.business.id, "brand");
    await markStepDone(t.business.id, "pricing");
    await markStepDone(t.business.id, "website");
    await updateBusiness(t.business.id, { phone: "(614) 555-0142", addressLine: "1 Main St", city: "Columbus", region: "OH", postalCode: "43215" });
    await campaign(t.business.id);

    progress = await setupProgress((await getBusiness(t.business.id))!);
    expect(progress.steps.filter((s) => s.done).map((s) => s.id)).toEqual(["website", "photos", "brand", "prices", "details", "ads"]);
    expect(progress.finished).toBe(true);
    // Only the optional social step is left, and it is offered last.
    expect(progress.nextStep).toBe("social");
  });

  it("keeps the website step open while claims wait for confirmation", async () => {
    const t = await createTenant("Pending Claims Roofing");
    await markStepDone(t.business.id, "website");
    await updateBusiness(t.business.id, { onboarding: { ...(await getBusiness(t.business.id))!.onboarding, suggestions: suggestions() } });
    const progress = await setupProgress((await getBusiness(t.business.id))!);
    expect(progress.steps[0]).toMatchObject({ id: "website", done: false, summary: "Check what we found on your website" });
  });

  it("records a step once even when marked twice at the same moment", async () => {
    const t = await createTenant("Twice Painting");
    await Promise.all([markStepDone(t.business.id, "brand"), markStepDone(t.business.id, "brand"), markStepDone(t.business.id, "pricing")]);
    const completed = (await getBusiness(t.business.id))!.onboarding.completed;
    expect(completed.filter((s) => s === "brand")).toHaveLength(1);
    expect(completed).toContain("pricing");
  });
});

describe("claims from the website", () => {
  it("applies only ticked claims, with the stored values, and earns matching badges", () => {
    const t = suggestions();
    const profile = { ...(baseProfile()), badges: ["Family Owned"] };
    const claims = confirmedClaims(t, ["licensed", "licenseNumber", "rating"], profile)!;
    expect(claims).toMatchObject({ licensed: true, licenseNumber: "ROC 123456", rating: t.rating, badges: ["Family Owned", "Licensed"] });
    expect(claims.insured).toBeUndefined();
    expect(claims.freeEstimates).toBeUndefined();
    expect(claims.offers).toBeUndefined();
  });

  it("refuses a licence number without the licence and ignores claims the site never made", () => {
    const claims = confirmedClaims(suggestions({ emergencyService: false }), ["licenseNumber", "emergencyService"], baseProfile());
    expect(claims).toBeNull();
  });

  it("adds a confirmed offer once", () => {
    const profile = { ...baseProfile(), offers: [{ title: "10% off gutter guards", details: "old", expires: null }] };
    expect(confirmedClaims(suggestions(), ["offer-0"], profile)).toBeNull();
  });
});

function baseProfile() {
  return {
    about: "",
    usps: [],
    yearsInBusiness: null,
    licenseNumber: null,
    licensed: false,
    insured: false,
    serviceAreas: [],
    offers: [],
    reviews: [],
    rating: null,
    badges: [],
    emergencyService: false,
    socialLinks: {},
    ownerName: "Ana",
    freeEstimates: false,
  };
}

describe("onboarding routes", () => {
  it("need a signed-in contractor", async () => {
    const reply = await request(statusRoute, { path: "/api/app/onboarding/status" });
    expect(reply.status).toBe(401);
  });

  it("saves the website step: corrected facts, ticked claims only, step done", async () => {
    const t = await createTenant("Summit Roofing");
    await updateBusiness(t.business.id, { onboarding: { ...t.business.onboarding, suggestions: suggestions() } });
    const reply = await request<OnboardingStatus>(websiteRoute, {
      path: "/api/app/onboarding/website",
      cookie: t.cookie,
      body: { facts: facts(t, { phone: "6145550111", city: "Columbus", region: "OH", serviceAreas: ["Dublin", "Hilliard"], about: "Roofs." }), acceptClaims: ["insured", "freeEstimates"] },
    });
    expect(reply.status).toBe(200);
    expect(reply.data.progress.steps[0].done).toBe(true);
    const saved = (await getBusiness(t.business.id))!;
    expect(saved.phone).toBe("(614) 555-0111");
    expect(saved.profile.serviceAreas).toEqual(["Dublin", "Hilliard"]);
    expect(saved.profile).toMatchObject({ insured: true, freeEstimates: true, licensed: false, licenseNumber: null, rating: null, offers: [] });
    expect(saved.profile.badges).toEqual(["Insured", "Free Estimates"]);
    expect(saved.onboarding.suggestions).toBeNull();
  });

  it("declining every claim drops them without touching the profile", async () => {
    const t = await createTenant("Careful Carpentry");
    await updateBusiness(t.business.id, { onboarding: { ...t.business.onboarding, suggestions: suggestions() } });
    const reply = await request(websiteRoute, { path: "/api/app/onboarding/website", cookie: t.cookie, body: { facts: facts(t), acceptClaims: [] } });
    expect(reply.status).toBe(200);
    const saved = (await getBusiness(t.business.id))!;
    expect(saved.onboarding.suggestions).toBeNull();
    expect(saved.profile).toMatchObject({ licensed: false, insured: false, freeEstimates: false, badges: [] });
  });

  it("reports field errors in the form's own field names", async () => {
    const t = await createTenant("Typo Tiling");
    const reply = await request(websiteRoute, { path: "/api/app/onboarding/website", cookie: t.cookie, body: { facts: facts(t, { postalCode: "12", region: "ZZ" }), acceptClaims: null } });
    expect(reply.status).toBe(400);
    expect(Object.keys(reply.error?.fields ?? {})).toEqual(expect.arrayContaining(["postalCode", "region"]));
  });

  it("requires every contact detail and then counts the step as done", async () => {
    const t = await createTenant("Detail Decks");
    const empty = await request(detailsRoute, { path: "/api/app/onboarding/details", cookie: t.cookie, body: { phone: "", addressLine: "", city: "", region: "", postalCode: "", ownerName: "" } });
    expect(empty.status).toBe(400);
    expect(Object.keys(empty.error?.fields ?? {}).sort()).toEqual(["addressLine", "city", "ownerName", "phone", "postalCode", "region"]);

    const ok = await request<OnboardingStatus>(detailsRoute, {
      path: "/api/app/onboarding/details",
      cookie: t.cookie,
      body: { phone: "614 555 0199", addressLine: "PO Box 12", city: "Columbus", region: "OH", postalCode: "43215", ownerName: "Ana" },
    });
    expect(ok.status).toBe(200);
    expect(ok.data.progress.steps.find((s) => s.id === "details")?.done).toBe(true);
  });

  it("marks brand and prices, and nothing else, through the step route", async () => {
    const t = await createTenant("Step Siding");
    const ok = await request<OnboardingStatus>(stepRoute, { path: "/api/app/onboarding/step", cookie: t.cookie, body: { step: "pricing" } });
    expect(ok.data.progress.steps.find((s) => s.id === "prices")?.done).toBe(true);
    const bad = await request(stepRoute, { path: "/api/app/onboarding/step", cookie: t.cookie, body: { step: "photos" } });
    expect(bad.status).toBe(400);
  });

  it("hides and shows the overview checklist", async () => {
    const t = await createTenant("Hide Handyman");
    const reply = await request<{ progress: SetupProgress }>(dismissRoute, { path: "/api/app/onboarding/dismiss", cookie: t.cookie, body: { dismissed: true } });
    expect(reply.data.progress.dismissed).toBe(true);
    expect((await getBusiness(t.business.id))!.onboarding.dismissed).toBe(true);
  });

  it("never reads or changes another business's setup", async () => {
    const a = await createTenant("Alpha Electric");
    const b = await createTenant("Bravo Electric");
    await saveImageAsset({ businessId: b.business.id, kind: "work_photo", visibility: "public", data: await photo(), originalName: "b.jpg" });
    await updateBusiness(b.business.id, { onboarding: { ...b.business.onboarding, suggestions: suggestions() } });

    const photos = await request<SetupPhotos>(photosRoute, { path: "/api/app/onboarding/photos", cookie: a.cookie });
    expect(photos.data.photos).toEqual([]);

    await request(stepRoute, { path: "/api/app/onboarding/step", cookie: a.cookie, body: { step: "brand" } });
    await request(dismissRoute, { path: "/api/app/onboarding/dismiss", cookie: a.cookie, body: { dismissed: true } });
    await request(websiteRoute, { path: "/api/app/onboarding/website", cookie: a.cookie, body: { facts: facts(a), acceptClaims: ["licensed"] } });

    const bAfter = (await getBusiness(b.business.id))!;
    expect(bAfter.onboarding.completed).toEqual([]);
    expect(bAfter.onboarding.dismissed).toBe(false);
    expect(bAfter.onboarding.suggestions).not.toBeNull();
    expect(bAfter.profile.licensed).toBe(false);
    expect(bAfter.name).toBe("Bravo Electric");

    const status = await request<OnboardingStatus>(statusRoute, { path: "/api/app/onboarding/status", cookie: b.cookie });
    expect(status.data.progress.steps.find((s) => s.id === "photos")?.done).toBe(true);
  });

  it("lists the contractor's photos with the stage the check found", async () => {
    const t = await createTenant("Photo Pavers");
    const asset = await saveImageAsset({ businessId: t.business.id, kind: "work_photo", visibility: "public", data: await photo(), originalName: "patio.jpg" });
    const db = await getDb();
    await db
      .update(schema.assets)
      .set({ analysis: { caption: "New patio", serviceKey: null, stage: "after", quality: 4, focus: { x: 0.5, y: 0.5 }, hasPeople: false, pairId: null, tags: [] } })
      .where((await import("drizzle-orm")).eq(schema.assets.id, asset.id));
    const reply = await request<SetupPhotos>(photosRoute, { path: "/api/app/onboarding/photos", cookie: t.cookie });
    expect(reply.data.photos).toEqual([expect.objectContaining({ id: asset.id, stage: "after", caption: "New patio" })]);
    expect(reply.data.photos[0].thumbUrl).toMatch(/^\/m\//);
  });
});
