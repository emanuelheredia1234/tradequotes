import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { adFacts, hasUnsupportedClaim } from "@/server/campaigns/guard";
import { closeDb, getDb, schema } from "@/server/db/client";
import { getBusiness, updateBusiness } from "@/server/businesses/service";
import { analyzeWebsiteJob, markWebsiteAnalysisFailed } from "@/server/onboarding/analyze";
import { confirmSuggestions, dismissSuggestions } from "@/server/onboarding/suggestions";
import type { SiteSnapshot } from "@/server/scrape/crawl";
import { createTenant, useLocalStorage } from "../media/helpers";

const snapshot: SiteSnapshot = {
  url: "https://summit-roofing.example/",
  pages: [
    {
      url: "https://summit-roofing.example/",
      kind: "home",
      title: "Summit Roofing | Roof repair and replacement in Austin",
      text: "Summit Roofing repairs and replaces roofs across Austin. Licensed and insured roofers. Free estimates on every roof replacement. Roof leak? Call us.",
    },
  ],
  siteName: "Summit Roofing",
  description: "Roof repair and replacement in Austin and Round Rock.",
  phones: ["5125550111"],
  emails: ["hello@summit-roofing.example"],
  addresses: [],
  socialLinks: { facebook: "https://facebook.com/summitroofing" },
  logoCandidates: [],
  images: [],
  colors: { primary: "#14365a", accent: "#f2a516" },
  reviews: [
    { author: "Maria G.", text: "They fixed our leak the same week and left the yard spotless. Very happy with the work.", rating: 5, source: "website" },
    { author: "Tom", text: "A testimonial printed on the site without any star rating next to it.", rating: 0, source: "website" },
  ],
  rating: { value: 4.8, count: 61, source: "website" },
  structured: [],
  warnings: [],
};

vi.mock("@/server/scrape/crawl", () => ({
  scanWebsite: vi.fn(async () => snapshot),
  downloadImage: vi.fn(async () => null),
  snapshotForPrompt: () => "",
}));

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

async function tenantWithSite(name: string) {
  const { business } = await createTenant(name);
  return updateBusiness(business.id, { websiteUrl: "https://summit-roofing.example/" });
}

describe("website analysis", () => {
  it("fills descriptive facts and contact details, but holds claims back as suggestions", async () => {
    const business = await tenantWithSite("Summit Roofing");
    const result = await analyzeWebsiteJob(business.id);
    expect(result.usedAi).toBe(false);

    const after = (await getBusiness(business.id))!;
    expect(after.tradeId).toBe("roofing");
    expect(after.phone).toBe("(512) 555-0111");
    expect(after.brand.colors.primary).toBe("#14365a");
    expect(after.profile.about).toContain("Roof repair");
    expect(after.profile.reviews.map((r) => r.text)).toEqual([snapshot.reviews[0].text]);
    expect(after.onboarding.websiteAnalysis?.status).toBe("done");
    expect(after.onboarding.completed).toContain("website");

    // Nothing an ad could misstate is in the profile yet.
    expect(after.profile.licensed).toBe(false);
    expect(after.profile.insured).toBe(false);
    expect(after.profile.freeEstimates).toBe(false);
    expect(after.profile.rating).toBeNull();
    expect(after.profile.badges).toEqual([]);
    expect(hasUnsupportedClaim("Free estimates from licensed roofers", adFacts(after))).toBe(true);

    expect(after.onboarding.suggestions).toMatchObject({
      licensed: true,
      insured: true,
      freeEstimates: true,
      rating: { value: 4.8, count: 61 },
      badges: expect.arrayContaining(["Licensed & Insured", "Free Estimates"]),
    });
  });

  it("applies only the claims the contractor confirms, then clears the suggestions", async () => {
    const business = await tenantWithSite("Summit Roofing Two");
    await analyzeWebsiteJob(business.id);

    const confirmed = await confirmSuggestions(business.id, { insured: true, freeEstimates: true, badges: ["Insured", "Free Estimates"] });

    expect(confirmed.profile.insured).toBe(true);
    expect(confirmed.profile.freeEstimates).toBe(true);
    expect(confirmed.profile.licensed).toBe(false);
    expect(confirmed.onboarding.suggestions).toBeNull();
    expect(hasUnsupportedClaim("Free estimates", adFacts(confirmed))).toBe(false);
    expect(hasUnsupportedClaim("Licensed roofers", adFacts(confirmed))).toBe(true);
  });

  it("dismissing suggestions applies none of them", async () => {
    const business = await tenantWithSite("Summit Roofing Three");
    await analyzeWebsiteJob(business.id);
    await dismissSuggestions(business.id);
    const after = (await getBusiness(business.id))!;
    expect(after.onboarding.suggestions).toBeNull();
    expect(after.profile.freeEstimates).toBe(false);
  });

  it("keeps what the contractor already entered", async () => {
    const business = await tenantWithSite("Summit Roofing Four");
    await updateBusiness(business.id, { phone: "(512) 555-0999", profile: { ...business.profile, about: "Our own words." } });
    await analyzeWebsiteJob(business.id);
    const after = (await getBusiness(business.id))!;
    expect(after.phone).toBe("(512) 555-0999");
    expect(after.profile.about).toBe("Our own words.");
  });

  it("explains a failed reading in words the contractor can act on", async () => {
    const business = await tenantWithSite("Summit Roofing Five");
    await markWebsiteAnalysisFailed(business.id, "ScrapeError: timeout after 12000 ms");
    const db = await getDb();
    const [row] = await db.select().from(schema.businesses).where(eq(schema.businesses.id, business.id));
    expect(row.onboarding.websiteAnalysis).toMatchObject({ status: "failed", error: expect.stringMatching(/could not reach your website/) });
  });
});
