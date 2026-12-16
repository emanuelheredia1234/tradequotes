import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { POST as scanRoute } from "@/app/api/app/onboarding/scan/route";
import { GET as statusRoute } from "@/app/api/app/onboarding/status/route";
import type { OnboardingStatus } from "@/components/onboarding/types";
import { getBusiness } from "@/server/businesses/service";
import { closeDb, getDb, schema } from "@/server/db/client";
import { drainJobs } from "@/server/jobs/queue";
import type { SiteSnapshot } from "@/server/scrape/crawl";
import { createTenant, useLocalStorage } from "../media/helpers";
import { request, resetAll } from "./helpers";

const snapshot: SiteSnapshot = {
  url: "https://ridge-roofing.example/",
  pages: [{ url: "https://ridge-roofing.example/", kind: "home", title: "Ridge Roofing", text: "Ridge Roofing replaces roofs in Austin. Licensed and insured." }],
  siteName: "Ridge Roofing",
  description: "Roof replacement in Austin.",
  phones: ["5125550123"],
  emails: [],
  addresses: [],
  socialLinks: {},
  logoCandidates: [],
  images: [],
  colors: null,
  reviews: [],
  rating: null,
  structured: [],
  warnings: [],
};

const scanWebsite = vi.fn(async (): Promise<SiteSnapshot> => snapshot);
vi.mock("@/server/scrape/crawl", () => ({
  scanWebsite: () => scanWebsite(),
  downloadImage: vi.fn(async () => null),
  snapshotForPrompt: () => "",
}));

// As in production, an always-on worker runs the jobs; the tests drive the queue by hand instead of racing a kick.
vi.mock("@/server/jobs/worker", () => ({ workerRunning: () => true }));

let cleanup: () => Promise<void>;
beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
});
beforeEach(async () => {
  await resetAll();
  scanWebsite.mockReset();
  scanWebsite.mockImplementation(async () => snapshot);
});
afterAll(async () => {
  await cleanup();
  await closeDb();
});

async function analyzeJobs(businessId: string) {
  const db = await getDb();
  return db.select().from(schema.jobs).where(eq(schema.jobs.businessId, businessId));
}

describe("website scan", () => {
  it("saves the address, starts one reading and reports it as queued", async () => {
    const t = await createTenant("Ridge Roofing");
    const reply = await request<OnboardingStatus & { started: boolean }>(scanRoute, { path: "/api/app/onboarding/scan", cookie: t.cookie, body: { websiteUrl: "ridge-roofing.example" } });
    expect(reply.status).toBe(200);
    expect(reply.data.started).toBe(true);
    expect(reply.data.website).toMatchObject({ websiteUrl: "https://ridge-roofing.example/", state: "queued" });
    const jobs = await analyzeJobs(t.business.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ type: "business.analyze_website", dedupeKey: `analyze-site:${t.business.id}` });
  });

  it("does not start a second reading while one is waiting or running", async () => {
    const t = await createTenant("Twice Roofing");
    await request(scanRoute, { path: "/api/app/onboarding/scan", cookie: t.cookie, body: { websiteUrl: "twice.example" } });
    const again = await request<{ started: boolean }>(scanRoute, { path: "/api/app/onboarding/scan", cookie: t.cookie, body: {} });
    expect(again.status).toBe(200);
    expect(again.data.started).toBe(false);
    expect(await analyzeJobs(t.business.id)).toHaveLength(1);

    // A different address while the first is pending would mix up the results.
    const other = await request(scanRoute, { path: "/api/app/onboarding/scan", cookie: t.cookie, body: { websiteUrl: "other.example" } });
    expect(other.status).toBe(409);
    expect((await getBusiness(t.business.id))!.websiteUrl).toBe("https://twice.example/");
  });

  it("finishes: status is done and the profile holds what was found", async () => {
    const t = await createTenant("Done Roofing");
    await request(scanRoute, { path: "/api/app/onboarding/scan", cookie: t.cookie, body: { websiteUrl: "ridge-roofing.example" } });
    await drainJobs({ types: ["business.analyze_website"] });
    const status = await request<OnboardingStatus>(statusRoute, { path: "/api/app/onboarding/status", cookie: t.cookie });
    expect(status.data.website).toMatchObject({ state: "done", pct: 100, error: null });
    // Claims wait for the contractor, so the step is not done yet.
    expect(status.data.progress.steps[0]).toMatchObject({ done: false, summary: "Check what we found on your website" });
    expect((await getBusiness(t.business.id))!.phone).toBe("(512) 555-0123");
  });

  it("reports a retry, then a failure in plain words", async () => {
    scanWebsite.mockImplementation(async () => {
      throw new Error("network timeout");
    });
    const t = await createTenant("Offline Roofing");
    await request(scanRoute, { path: "/api/app/onboarding/scan", cookie: t.cookie, body: { websiteUrl: "offline.example" } });
    await drainJobs({ types: ["business.analyze_website"] });

    let status = await request<OnboardingStatus>(statusRoute, { path: "/api/app/onboarding/status", cookie: t.cookie });
    expect(status.data.website.state).toBe("retrying");

    const db = await getDb();
    await db.update(schema.jobs).set({ runAt: new Date(Date.now() - 1000) }).where(eq(schema.jobs.businessId, t.business.id));
    await drainJobs({ types: ["business.analyze_website"] });

    status = await request<OnboardingStatus>(statusRoute, { path: "/api/app/onboarding/status", cookie: t.cookie });
    expect(status.data.website.state).toBe("failed");
    expect(status.data.website.error).toMatch(/could not reach your website/i);
    expect(status.data.website.error).not.toMatch(/timeout/);

    // The contractor can try again after a failure.
    scanWebsite.mockImplementation(async () => snapshot);
    const again = await request<{ started: boolean }>(scanRoute, { path: "/api/app/onboarding/scan", cookie: t.cookie, body: {} });
    expect(again.data.started).toBe(true);
  });

  it("refuses an address that is not a website", async () => {
    const t = await createTenant("Bad Address Roofing");
    const reply = await request(scanRoute, { path: "/api/app/onboarding/scan", cookie: t.cookie, body: { websiteUrl: "javascript:alert(1)" } });
    expect(reply.status).toBe(400);
    expect(reply.error?.fields?.websiteUrl).toBeTruthy();
    expect(await analyzeJobs(t.business.id)).toHaveLength(0);
  });

  it("only ever reads and starts the caller's own business", async () => {
    const a = await createTenant("Alpha Roofing");
    const b = await createTenant("Bravo Roofing");
    await request(scanRoute, { path: "/api/app/onboarding/scan", cookie: b.cookie, body: { websiteUrl: "bravo.example" } });
    const reply = await request<OnboardingStatus>(scanRoute, { path: "/api/app/onboarding/scan", cookie: a.cookie, body: { websiteUrl: "alpha.example" } });
    expect(reply.data.website.websiteUrl).toBe("https://alpha.example/");
    expect(await analyzeJobs(a.business.id)).toHaveLength(1);
    expect(await analyzeJobs(b.business.id)).toHaveLength(1);
    expect((await getBusiness(b.business.id))!.websiteUrl).toBe("https://bravo.example/");
    const statusA = await request<OnboardingStatus>(statusRoute, { path: "/api/app/onboarding/status", cookie: a.cookie });
    expect(statusA.data.website.websiteUrl).toBe("https://alpha.example/");
  });
});
