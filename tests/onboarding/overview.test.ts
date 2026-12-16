import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as overviewRoute } from "@/app/api/app/overview/route";
import type { Performance } from "@/components/overview/types";
import { updateBusiness } from "@/server/businesses/service";
import { closeDb, getDb, schema } from "@/server/db/client";
import { needsYou } from "@/server/overview/needs-you";
import { durationLabel, performance } from "@/server/overview/performance";
import { newId, newToken } from "@/lib/ids";
import type { CreativeSpec, LeadSource, LeadStatus } from "@/lib/types";
import { createTenant, useLocalStorage, type Tenant } from "../media/helpers";
import { request, resetAll } from "./helpers";

// 12:00 noon on Wednesday Dec 16 in Chicago.
const NOW = new Date("2026-12-16T18:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let cleanup: () => Promise<void>;
beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
});
beforeEach(resetAll);
afterAll(async () => {
  await cleanup();
  await closeDb();
});

const spec: CreativeSpec = {
  template: "hero",
  angle: "proof",
  photoIds: [],
  headline: "Kitchens done *right*",
  subhead: "",
  cta: "Get a price",
  badge: "",
  bullets: [],
  review: null,
  photoCaptions: [],
  music: "none",
  seed: 1,
};

async function lead(businessId: string, opts: { name: string; status: LeadStatus; createdAt: Date; source?: LeadSource; firstActionAt?: Date | null; wonValueCents?: number }) {
  const db = await getDb();
  const id = newId("led");
  await db.insert(schema.leads).values({
    id,
    businessId,
    publicToken: newToken(),
    name: opts.name,
    email: `${opts.name.toLowerCase().replace(/\W/g, "")}@example.com`,
    phone: "6145550100",
    serviceName: "Kitchen remodel",
    status: opts.status,
    createdAt: opts.createdAt,
    source: opts.source ?? {},
    firstActionAt: opts.firstActionAt ?? null,
    wonValueCents: opts.wonValueCents ?? null,
    city: "Evanston",
  });
  return id;
}

async function estimate(businessId: string, leadId: string, sentAt: Date, viewedAt: Date | null) {
  const db = await getDb();
  await db.insert(schema.estimates).values({ id: newId("est"), businessId, leadId, status: "sent", sentAt, firstViewedAt: viewedAt, totalLowCents: 100_000, totalHighCents: 200_000 });
}

async function booking(businessId: string, leadId: string, startsAt: Date, createdAt: Date, status: "confirmed" | "canceled" = "confirmed") {
  const db = await getDb();
  await db.insert(schema.bookings).values({
    id: newId("bkg"),
    businessId,
    leadId,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 2 * HOUR),
    timezone: "America/Chicago",
    address: "12 Elm St, Evanston",
    manageToken: newToken(),
    status,
    createdAt,
  });
}

async function event(businessId: string, type: "link_click" | "form_view" | "form_start", createdAt: Date, extra: { linkCode?: string; visitorId?: string } = {}) {
  const db = await getDb();
  await db.insert(schema.events).values({ businessId, type, createdAt, linkCode: extra.linkCode ?? null, visitorId: extra.visitorId ?? null });
}

/** A week of activity whose numbers are worked out by hand in the tests below. */
async function seed(t: Tenant) {
  const db = await getDb();
  const id = t.business.id;
  await updateBusiness(id, { timezone: "America/Chicago" });
  const creativeId = newId("crv");
  await db.insert(schema.creatives).values({ id: creativeId, businessId: id, kind: "image", status: "ready", spec, copy: { caption: "", shortCaption: "", title: "", hashtags: [], altText: "" } });
  const postId = newId("pst");
  await db.insert(schema.posts).values({ id: postId, businessId: id, creativeId, status: "published", platforms: ["facebook"], publishedAt: ago(3 * DAY) });
  await db.insert(schema.links).values([
    { code: `p${id.slice(-6)}`, businessId: id, postId, platform: "facebook" },
    { code: `b${id.slice(-6)}`, businessId: id, platform: "instagram", label: "bio" },
  ]);
  for (let i = 0; i < 3; i++) await event(id, "link_click", ago(2 * DAY + i * MIN), { linkCode: `p${id.slice(-6)}` });
  for (let i = 0; i < 2; i++) await event(id, "link_click", ago(DAY + i * MIN), { linkCode: `b${id.slice(-6)}` });
  for (const v of ["visitor-aaaa1", "visitor-aaaa1", "visitor-bbbb2", "visitor-cccc3"]) await event(id, "form_view", ago(DAY), { visitorId: v });
  for (const v of ["visitor-aaaa1", "visitor-bbbb2"]) await event(id, "form_start", ago(DAY), { visitorId: v });

  const l1 = await lead(id, { name: "Ann Exact", status: "booked", createdAt: ago(2 * DAY), source: { platform: "facebook", postId, confidence: "exact" }, firstActionAt: ago(2 * DAY - 30 * MIN) });
  await estimate(id, l1, ago(2 * DAY - 20_000), ago(2 * DAY - HOUR));
  // Tomorrow 10 am in Chicago.
  await booking(id, l1, new Date("2026-12-17T16:00:00Z"), ago(DAY));

  const l2 = await lead(id, { name: "Ben Modeled", status: "won", createdAt: ago(DAY), source: { platform: "instagram", postId, confidence: "modeled" }, firstActionAt: ago(DAY - 10 * MIN), wonValueCents: 500_000 });
  await estimate(id, l2, ago(DAY - 40_000), ago(DAY - HOUR));
  // Today 2 pm in Chicago.
  await booking(id, l2, new Date(NOW.getTime() + 2 * HOUR), ago(DAY - HOUR));

  await lead(id, { name: "Cara New", status: "new", createdAt: ago(30 * MIN) });
  const l4 = await lead(id, { name: "Dan Review", status: "needs_review", createdAt: ago(3 * HOUR) });
  await booking(id, l4, new Date(NOW.getTime() + 3 * HOUR), ago(HOUR), "canceled");
  await lead(id, { name: "Spam Bot", status: "spam", createdAt: ago(DAY) });
  await lead(id, { name: "Old Lost", status: "lost", createdAt: ago(20 * DAY), firstActionAt: ago(20 * DAY - HOUR) });
  // Yesterday's visit is over and not shown.
  await booking(id, l1, ago(DAY), ago(DAY + HOUR));
  return { postId, creativeId };
}

describe("overview numbers", () => {
  it("match the hand count for the last 7 days", async () => {
    const t = await createTenant("Count Kitchens");
    const { postId } = await seed(t);
    const p = await performance({ id: t.business.id, timezone: "America/Chicago" }, 7, NOW);

    expect(p.rangeLabel).toBe("Dec 10 – Dec 16");
    expect(Object.fromEntries(p.steps.map((s) => [s.key, s.value]))).toEqual({ clicks: 5, visits: 3, requests: 4, sent: 2, opened: 2, booked: 2, won: 1 });
    expect(Object.fromEntries(p.steps.map((s) => [s.key, s.rate]))).toEqual({ clicks: null, visits: 0.6, requests: 1, sent: 0.5, opened: 1, booked: 1, won: 0.5 });
    expect(p.wonValueCents).toBe(500_000);
    expect(p.estimateSpeed).toBe("under a minute");
    expect(p.estimateSamples).toBe(2);
    expect(p.replySpeed).toBe("20 min");
    expect(p.replySamples).toBe(2);

    expect(p.chart).toHaveLength(7);
    expect(p.chart.map((d) => [d.date, d.requests, d.bookings]).filter(([, r, b]) => r || b)).toEqual([
      ["2026-12-14", 1, 0],
      ["2026-12-15", 1, 2],
      ["2026-12-16", 2, 0],
    ]);

    const sources = Object.fromEntries(p.sources.map((s) => [s.platform, { clicks: s.clicks, requests: s.requests, exact: s.exact, modeled: s.modeled }]));
    expect(sources).toEqual({
      facebook: { clicks: 3, requests: 1, exact: 1, modeled: 0 },
      instagram: { clicks: 2, requests: 1, exact: 0, modeled: 1 },
      direct: { clicks: 0, requests: 2, exact: 0, modeled: 0 },
    });

    expect(p.topPosts).toEqual([
      expect.objectContaining({ postId, headline: "Kitchens done right", platforms: ["Facebook"], publishedLabel: "Dec 13", clicks: 3, requests: 2, exact: 1, modeled: 1, booked: 2 }),
    ]);
    expect(p.empty).toBe(false);
  });

  it("include older requests in the 30-day view", async () => {
    const t = await createTenant("Month Kitchens");
    await seed(t);
    const p = await performance({ id: t.business.id, timezone: "America/Chicago" }, 30, NOW);
    expect(p.steps.find((s) => s.key === "requests")?.value).toBe(5);
    expect(p.chart).toHaveLength(30);
  });

  it("are empty for a brand-new business", async () => {
    const t = await createTenant("Fresh Start Kitchens");
    const p = await performance(t.business, 30, NOW);
    expect(p.empty).toBe(true);
    expect(p.sources).toEqual([]);
    expect(p.topPosts).toEqual([]);
  });

  it("word durations plainly", () => {
    expect(durationLabel(12)).toBe("under a minute");
    expect(durationLabel(18 * 60)).toBe("18 min");
    expect(durationLabel(125 * 60)).toBe("2 h 5 min");
    expect(durationLabel(3 * 86400)).toBe("3 days");
  });
});

describe("needs you", () => {
  it("lists estimates to review, unopened requests with their wait, and today's and tomorrow's visits", async () => {
    const t = await createTenant("Busy Kitchens");
    await seed(t);
    const other = await createTenant("Other Kitchens");
    await seed(other);
    const n = await needsYou({ id: t.business.id, timezone: "America/Chicago", profile: { ...t.business.profile, freeEstimates: true } }, NOW);

    expect(n.review).toEqual([expect.objectContaining({ name: "Dan Review", waited: "3 hours", overdue: true })]);
    expect(n.reviewCount).toBe(1);
    expect(n.unopened).toEqual([expect.objectContaining({ name: "Cara New", waited: "30 min", overdue: true })]);
    expect(n.unopenedCount).toBe(1);
    expect(n.appointments.map((a) => [a.name, a.day, a.timeLabel, a.kindLabel, a.place])).toEqual([
      ["Ben Modeled", "today", "2–4 pm", "Free on-site visit", "Evanston"],
      ["Ann Exact", "tomorrow", "10 am – 12 pm", "Free on-site visit", "Evanston"],
    ]);
    expect(n.noRequestsEver).toBe(false);
  });

  it("knows when there has never been a request", async () => {
    const t = await createTenant("Quiet Kitchens");
    const n = await needsYou(t.business, NOW);
    expect(n).toMatchObject({ reviewCount: 0, unopenedCount: 0, appointments: [], noRequestsEver: true });
  });
});

describe("overview route", () => {
  it("answers with the caller's own numbers only", async () => {
    const a = await createTenant("Alpha Kitchens");
    const b = await createTenant("Bravo Kitchens");
    await seed(b);
    const reply = await request<{ performance: Performance }>(overviewRoute, { path: "/api/app/overview?days=90", cookie: a.cookie });
    expect(reply.status).toBe(200);
    expect(reply.data.performance.days).toBe(90);
    expect(reply.data.performance.empty).toBe(true);
    expect(reply.text).not.toContain("Ann Exact");
  });

  it("refuses other periods and visitors who are not signed in", async () => {
    const a = await createTenant("Period Kitchens");
    expect((await request(overviewRoute, { path: "/api/app/overview?days=365", cookie: a.cookie })).status).toBe(400);
    expect((await request(overviewRoute, { path: "/api/app/overview" })).status).toBe(401);
  });
});
