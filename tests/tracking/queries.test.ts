import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb } from "@/server/db/client";
import type { Business, Link, Post } from "@/server/db/schema";
import { bySource, byPost, funnel, lastDaysRange, responseTimes, timeline } from "@/server/analytics/queries";
import { createLink } from "@/server/links/service";
import { addEvents, createBooking, createEstimate, createLead, createPost, createTenant } from "./helpers";

/**
 * One week of a Los Angeles roofer (UTC-8 in December), with a rival business
 * active in the same week. Every expected number below is worked out by hand
 * from this table.
 *
 * Posts            platforms            published (UTC)
 *   p1             facebook, instagram  Dec 2 18:00
 *   p2             instagram            Nov 20 18:00   (before the week, still drawing a lead)
 *   p3             tiktok               Nov 1 18:00    (no activity: not listed)
 *   draft          facebook             never          (not listed)
 *
 * Links            fb = p1 on facebook, ig2 = p2 on instagram, bio = instagram profile link
 *
 * Clicks in week   fb x3, bio x2, ig2 x1 = 6        (one more on fb on Nov 30: outside)
 * Form views       visitors v1 (twice), v2, v3, v4 = 4 distinct   (v9 on Nov 30: outside)
 * Form starts      v1 (twice), v2, v3 = 3 distinct
 *
 * Leads   created (UTC)   local day  source                        estimate (s after)     first action  booking            outcome
 *   l8    Dec 1 08:00:00  Dec 1      google_business               sent 60 shown 50 v 50  -             -                  viewed
 *   l1    Dec 2 20:00     Dec 2      facebook, p1, exact           sent 30 shown 20 v 20  10 min        Dec 3 20:00 done   won $5,000
 *   l2    Dec 3 07:30     Dec 2      instagram, p1, modeled        sent 90 viewed 200     30 min        Dec 4 07:30 conf.  booked
 *   l3    Dec 5 10:00     Dec 5      instagram, p2, exact          sent 400               -             -                  estimate_sent
 *   l4    Dec 6 12:00     Dec 6      (none)                        held for review        5 min         Dec 6 13:00 cancel won $1,200
 *   l5    Dec 7 09:00     Dec 7      instagram bio, no post        -                      -             -                  new
 *   spam  Dec 4 12:00     -          facebook, p1, exact           sent 10                1 min         Dec 4 13:00 conf.  spam: ignored
 *   early Dec 1 07:59:59  -          one second before the week                                                            ignored
 *   late  Dec 8 08:00:00  -          the first instant after the week                                                      ignored
 */
const WEEK = { from: new Date("2026-12-01T08:00:00Z"), to: new Date("2026-12-08T08:00:00Z") };
const utc = (text: string) => new Date(`2026-${text}Z`);

let acme: Business;
let rival: Business;
let p1: Post;
let p2: Post;
let fb: Link;
let bio: Link;
let ig2: Link;

beforeAll(async () => {
  acme = await createTenant("Acme Roofing", { timezone: "America/Los_Angeles" });
  rival = await createTenant("Rival Roofing", { timezone: "America/Los_Angeles" });

  p1 = await createPost(acme, { platforms: ["facebook", "instagram"], publishedAt: utc("12-02T18:00:00") });
  p2 = await createPost(acme, { platforms: ["instagram"], publishedAt: utc("11-20T18:00:00") });
  await createPost(acme, { platforms: ["tiktok"], publishedAt: utc("11-01T18:00:00") });
  await createPost(acme, { platforms: ["facebook"], publishedAt: null });

  fb = await createLink({ businessId: acme.id, postId: p1.id, platform: "facebook" });
  ig2 = await createLink({ businessId: acme.id, postId: p2.id, platform: "instagram" });
  bio = await createLink({ businessId: acme.id, platform: "instagram", label: "bio" });

  await addEvents(acme, "link_click", utc("12-02T19:00:00"), [{ linkCode: fb.code }, { linkCode: fb.code }, { linkCode: bio.code }]);
  await addEvents(acme, "link_click", utc("12-05T09:00:00"), [{ linkCode: fb.code }, { linkCode: bio.code }, { linkCode: ig2.code }]);
  await addEvents(acme, "link_click", utc("11-30T19:00:00"), [{ linkCode: fb.code }]);
  await addEvents(acme, "form_view", utc("12-02T19:01:00"), [{ visitorId: "visitor-1" }, { visitorId: "visitor-1" }, { visitorId: "visitor-2" }]);
  await addEvents(acme, "form_view", utc("12-05T09:01:00"), [{ visitorId: "visitor-3" }, { visitorId: "visitor-4" }]);
  await addEvents(acme, "form_view", utc("11-30T19:01:00"), [{ visitorId: "visitor-9" }]);
  await addEvents(acme, "form_start", utc("12-02T19:02:00"), [{ visitorId: "visitor-1" }, { visitorId: "visitor-1" }, { visitorId: "visitor-2" }]);
  await addEvents(acme, "form_start", utc("12-05T09:02:00"), [{ visitorId: "visitor-3" }]);
  // Other event types in the week never count as clicks, views or starts.
  await addEvents(acme, "form_step", utc("12-05T09:03:00"), [{ visitorId: "visitor-3" }, { visitorId: "visitor-7" }]);

  const l8 = await createLead(acme, { createdAt: utc("12-01T08:00:00"), status: "viewed", source: { platform: "google_business", postId: null, confidence: null } });
  await createEstimate(l8, { sent: 60, shown: 50, viewed: 50 });

  const l1 = await createLead(acme, {
    createdAt: utc("12-02T20:00:00"),
    status: "won",
    wonValueCents: 500_000,
    firstActionAfterMinutes: 10,
    source: { code: fb.code, platform: "facebook", postId: p1.id, confidence: "exact" },
  });
  await createEstimate(l1, { sent: 30, shown: 20, viewed: 20 });
  await createBooking(l1, { createdAt: utc("12-03T20:00:00"), status: "completed" });

  const l2 = await createLead(acme, {
    createdAt: utc("12-03T07:30:00"),
    status: "booked",
    firstActionAfterMinutes: 30,
    source: { code: bio.code, platform: "instagram", postId: p1.id, confidence: "modeled" },
  });
  // A superseded first draft that was never sent must not make the response look slower or faster.
  await createEstimate(l2, {});
  await createEstimate(l2, { sent: 90, viewed: 200 });
  await createBooking(l2, { createdAt: utc("12-04T07:30:00") });

  const l3 = await createLead(acme, { createdAt: utc("12-05T10:00:00"), status: "estimate_sent", source: { code: ig2.code, platform: "instagram", postId: p2.id, confidence: "exact" } });
  await createEstimate(l3, { sent: 400 });

  const l4 = await createLead(acme, { createdAt: utc("12-06T12:00:00"), status: "won", wonValueCents: 120_000, firstActionAfterMinutes: 5 });
  await createEstimate(l4, {});
  await createBooking(l4, { createdAt: utc("12-06T13:00:00"), status: "canceled" });

  await createLead(acme, { createdAt: utc("12-07T09:00:00"), source: { code: bio.code, platform: "instagram", postId: null, confidence: null } });

  const spam = await createLead(acme, {
    createdAt: utc("12-04T12:00:00"),
    status: "spam",
    wonValueCents: 777_777,
    firstActionAfterMinutes: 1,
    source: { code: fb.code, platform: "facebook", postId: p1.id, confidence: "exact" },
  });
  await createEstimate(spam, { sent: 10, shown: 10, viewed: 10 });
  await createBooking(spam, { createdAt: utc("12-04T13:00:00") });

  for (const createdAt of [utc("12-01T07:59:59"), utc("12-08T08:00:00")]) {
    const outside = await createLead(acme, {
      createdAt,
      status: "won",
      wonValueCents: 999_999,
      firstActionAfterMinutes: 1000,
      source: { code: fb.code, platform: "facebook", postId: p1.id, confidence: "exact" },
    });
    await createEstimate(outside, { sent: 5000, shown: 5000, viewed: 5000 });
    await createBooking(outside, { createdAt: new Date(createdAt.getTime() + 60_000) });
  }

  // The rival is busy in the same week, on the same platforms.
  const theirPost = await createPost(rival, { platforms: ["facebook", "instagram"], publishedAt: utc("12-03T18:00:00") });
  const theirLink = await createLink({ businessId: rival.id, postId: theirPost.id, platform: "facebook" });
  await addEvents(rival, "link_click", utc("12-03T19:00:00"), Array.from({ length: 5 }, () => ({ linkCode: theirLink.code })));
  // Rows that name the other tenant's link or post must change nothing for either side.
  await addEvents(rival, "link_click", utc("12-03T19:00:00"), [{ linkCode: fb.code }]);
  await addEvents(rival, "form_view", utc("12-03T19:01:00"), [{ visitorId: "visitor-1" }, { visitorId: "visitor-50" }, { visitorId: "visitor-51" }]);
  await addEvents(rival, "form_start", utc("12-03T19:02:00"), [{ visitorId: "visitor-50" }]);
  for (const hour of ["10", "11"]) {
    const theirs = await createLead(rival, {
      createdAt: utc(`12-03T${hour}:00:00`),
      status: "won",
      wonValueCents: 4_000_000,
      firstActionAfterMinutes: 600,
      source: { code: theirLink.code, platform: "facebook", postId: theirPost.id, confidence: "exact" },
    });
    await createEstimate(theirs, { sent: 3000, shown: 3000, viewed: 3000 });
    await createBooking(theirs, { createdAt: utc(`12-03T${hour}:30:00`) });
  }
});

afterAll(async () => {
  await closeDb();
});

describe("funnel", () => {
  it("counts each step for the week", async () => {
    const result = await funnel(acme.id, WEEK);
    expect(result).toMatchObject({
      clicks: 6,
      formViews: 4,
      formStarts: 3,
      leads: 6,
      estimatesSent: 4,
      estimatesViewed: 3,
      bookings: 2,
      jobsWon: 2,
      wonRevenueCents: 620_000,
    });
  });

  it("gives the share of each step that reached the next", async () => {
    const { rates } = await funnel(acme.id, WEEK);
    expect(rates.clickToView).toBeCloseTo(4 / 6, 10);
    expect(rates.viewToStart).toBeCloseTo(3 / 4, 10);
    // Six requests from three tracked starts: capped, because a rate above 100% means nothing.
    expect(rates.startToLead).toBe(1);
    expect(rates.leadToEstimate).toBeCloseTo(4 / 6, 10);
    expect(rates.estimateToView).toBeCloseTo(3 / 4, 10);
    expect(rates.viewToBooking).toBeCloseTo(2 / 3, 10);
    expect(rates.bookingToWon).toBe(1);
  });

  it("includes the first instant of the range and excludes the last", async () => {
    const firstSecond = await funnel(acme.id, { from: utc("12-01T08:00:00"), to: utc("12-01T08:00:01") });
    expect(firstSecond.leads).toBe(1);
    const lastSecond = await funnel(acme.id, { from: utc("12-08T07:59:59"), to: utc("12-08T08:00:00") });
    expect(lastSecond.leads).toBe(0);
    const justAfter = await funnel(acme.id, { from: utc("12-08T08:00:00"), to: utc("12-08T08:00:01") });
    expect(justAfter).toMatchObject({ leads: 1, jobsWon: 1, wonRevenueCents: 999_999 });
  });

  it("returns zeros and no rates for a business with nothing yet", async () => {
    const fresh = await createTenant("Fresh Start Fencing");
    expect(await funnel(fresh.id, WEEK)).toEqual({
      clicks: 0,
      formViews: 0,
      formStarts: 0,
      leads: 0,
      estimatesSent: 0,
      estimatesViewed: 0,
      bookings: 0,
      jobsWon: 0,
      wonRevenueCents: 0,
      rates: { clickToView: null, viewToStart: null, startToLead: null, leadToEstimate: null, estimateToView: null, viewToBooking: null, bookingToWon: null },
    });
  });

  it("shows the rival only its own numbers", async () => {
    expect(await funnel(rival.id, WEEK)).toMatchObject({
      // Five clicks on its own link; the stray row that names Acme's link is no click of the rival's, as in bySource.
      clicks: 5,
      formViews: 3,
      formStarts: 1,
      leads: 2,
      estimatesSent: 2,
      estimatesViewed: 2,
      bookings: 2,
      jobsWon: 2,
      wonRevenueCents: 8_000_000,
    });
  });
});

describe("bySource", () => {
  const none = { leads: 0, bookings: 0, won: 0, revenueCents: 0 };

  it("reports clicks and outcomes per platform, exact and modeled apart, busiest first", async () => {
    expect(await bySource(acme.id, WEEK)).toEqual([
      {
        platform: "instagram",
        clicks: 3,
        postClicks: 1,
        leads: 3,
        bookings: 1,
        won: 0,
        revenueCents: 0,
        exact: { leads: 1, bookings: 0, won: 0, revenueCents: 0 },
        modeled: { leads: 1, bookings: 1, won: 0, revenueCents: 0 },
      },
      {
        platform: "facebook",
        clicks: 3,
        postClicks: 3,
        leads: 1,
        bookings: 1,
        won: 1,
        revenueCents: 500_000,
        exact: { leads: 1, bookings: 1, won: 1, revenueCents: 500_000 },
        modeled: none,
      },
      { platform: "direct", clicks: 0, postClicks: 0, leads: 1, bookings: 0, won: 1, revenueCents: 120_000, exact: none, modeled: none },
      { platform: "google_business", clicks: 0, postClicks: 0, leads: 1, bookings: 0, won: 0, revenueCents: 0, exact: none, modeled: none },
    ]);
  });

  it.each([["Acme", () => acme], ["the rival, which has a stray click row naming Acme's link", () => rival]])("adds up to the funnel for %s", async (_name, tenant) => {
    const id = tenant().id;
    const [sources, totals] = await Promise.all([bySource(id, WEEK), funnel(id, WEEK)]);
    const sum = (pick: (s: (typeof sources)[number]) => number) => sources.reduce((n, s) => n + pick(s), 0);
    expect(sum((s) => s.clicks)).toBe(totals.clicks);
    expect(sum((s) => s.leads)).toBe(totals.leads);
    expect(sum((s) => s.bookings)).toBe(totals.bookings);
    expect(sum((s) => s.won)).toBe(totals.jobsWon);
    expect(sum((s) => s.revenueCents)).toBe(totals.wonRevenueCents);
  });

  it("lists a platform that only had clicks", async () => {
    const dayOfClicks = await bySource(acme.id, { from: utc("12-05T08:00:00"), to: utc("12-05T09:30:00") });
    expect(dayOfClicks).toEqual([
      { platform: "instagram", clicks: 2, postClicks: 1, ...none, exact: none, modeled: none },
      { platform: "facebook", clicks: 1, postClicks: 1, ...none, exact: none, modeled: none },
    ]);
  });

  it("is empty when nothing happened", async () => {
    expect(await bySource(acme.id, { from: utc("06-01T00:00:00"), to: utc("06-08T00:00:00") })).toEqual([]);
  });

  it("shows the rival only its own numbers, and does not credit a click on a link it does not own", async () => {
    expect(await bySource(rival.id, WEEK)).toEqual([
      {
        platform: "facebook",
        clicks: 5,
        postClicks: 5,
        leads: 2,
        bookings: 2,
        won: 2,
        revenueCents: 8_000_000,
        exact: { leads: 2, bookings: 2, won: 2, revenueCents: 8_000_000 },
        modeled: none,
      },
    ]);
  });
});

describe("byPost", () => {
  it("lists posts published or active in the week with their numbers, newest first", async () => {
    const posts = await byPost(acme.id, WEEK);
    expect(posts).toEqual([
      {
        postId: p1.id,
        creativeId: p1.creativeId,
        platforms: ["facebook", "instagram"],
        status: "published",
        publishedAt: utc("12-02T18:00:00"),
        clicks: 3,
        leads: 2,
        exactLeads: 1,
        modeledLeads: 1,
        bookings: 2,
        won: 1,
        revenueCents: 500_000,
      },
      {
        postId: p2.id,
        creativeId: p2.creativeId,
        platforms: ["instagram"],
        status: "published",
        publishedAt: utc("11-20T18:00:00"),
        clicks: 1,
        leads: 1,
        exactLeads: 1,
        modeledLeads: 0,
        bookings: 0,
        won: 0,
        revenueCents: 0,
      },
    ]);
  });

  it("lists a post published in the range even before it has any activity", async () => {
    const november = await byPost(acme.id, { from: utc("11-01T00:00:00"), to: utc("11-25T00:00:00") });
    expect(november.map((p) => [p.platforms, p.clicks, p.leads])).toEqual([
      [["instagram"], 0, 0],
      [["tiktok"], 0, 0],
    ]);
  });

  it("honours the limit", async () => {
    const top = await byPost(acme.id, WEEK, { limit: 1 });
    expect(top.map((p) => p.postId)).toEqual([p1.id]);
  });

  it("shows the rival only its own post", async () => {
    const posts = await byPost(rival.id, WEEK);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ platforms: ["facebook", "instagram"], clicks: 5, leads: 2, exactLeads: 2, modeledLeads: 0, bookings: 2, won: 2, revenueCents: 8_000_000 });
    expect(posts[0].postId).not.toBe(p1.id);
  });
});

describe("responseTimes", () => {
  it("gives the median time to an estimate and to the contractor's first action", async () => {
    // Seconds to estimate: 20 (l1, shown before sent), 50 (l8), 90 (l2), 400 (l3) -> median (50 + 90) / 2.
    // Minutes to first action: 5 (l4), 10 (l1), 30 (l2) -> median 10.
    expect(await responseTimes(acme.id, WEEK)).toEqual({
      medianSecondsToEstimate: 70,
      estimateSamples: 4,
      medianMinutesToFirstAction: 10,
      firstActionSamples: 3,
    });
  });

  it("uses the middle value for an odd number of leads", async () => {
    // Leads of Dec 2 to Dec 5 local time: l1 (20 s, 10 min), l2 (90 s, 30 min), l3 (400 s, no action).
    expect(await responseTimes(acme.id, { from: utc("12-02T08:00:00"), to: utc("12-06T08:00:00") })).toEqual({
      medianSecondsToEstimate: 90,
      estimateSamples: 3,
      medianMinutesToFirstAction: 20,
      firstActionSamples: 2,
    });
  });

  it("has no medians when there is nothing to measure", async () => {
    expect(await responseTimes(acme.id, { from: utc("12-07T08:00:00"), to: utc("12-08T08:00:00") })).toEqual({
      medianSecondsToEstimate: null,
      estimateSamples: 0,
      medianMinutesToFirstAction: null,
      firstActionSamples: 0,
    });
  });

  it("measures the rival on its own leads", async () => {
    expect(await responseTimes(rival.id, WEEK)).toEqual({ medianSecondsToEstimate: 3000, estimateSamples: 2, medianMinutesToFirstAction: 600, firstActionSamples: 2 });
  });
});

describe("timeline", () => {
  it("counts requests and bookings per local day and fills quiet days with zeros", async () => {
    expect(await timeline(acme, WEEK)).toEqual([
      { date: "2026-12-01", leads: 1, bookings: 0 },
      // l2 arrived at 07:30 UTC on Dec 3, which is 23:30 on Dec 2 in Los Angeles.
      { date: "2026-12-02", leads: 2, bookings: 0 },
      // Both bookings were made on Dec 3 local time; one of them on Dec 4 by the UTC calendar.
      { date: "2026-12-03", leads: 0, bookings: 2 },
      { date: "2026-12-04", leads: 0, bookings: 0 },
      { date: "2026-12-05", leads: 1, bookings: 0 },
      { date: "2026-12-06", leads: 1, bookings: 0 },
      { date: "2026-12-07", leads: 1, bookings: 0 },
    ]);
  });

  it("draws the day boundaries where the business's time zone puts them", async () => {
    const inUtc = await timeline({ id: acme.id, timezone: "UTC" }, WEEK);
    expect(inUtc).toEqual([
      { date: "2026-12-01", leads: 1, bookings: 0 },
      { date: "2026-12-02", leads: 1, bookings: 0 },
      { date: "2026-12-03", leads: 1, bookings: 1 },
      { date: "2026-12-04", leads: 0, bookings: 1 },
      { date: "2026-12-05", leads: 1, bookings: 0 },
      { date: "2026-12-06", leads: 1, bookings: 0 },
      { date: "2026-12-07", leads: 1, bookings: 0 },
      // The range ends at 08:00 UTC on Dec 8, so in UTC it reaches into an eighth day.
      { date: "2026-12-08", leads: 0, bookings: 0 },
    ]);

    // Sydney is 19 hours ahead of Los Angeles in December: 20:00 UTC on Dec 2 is already Dec 3 there.
    const inSydney = await timeline({ id: acme.id, timezone: "Australia/Sydney" }, { from: utc("12-02T13:00:00"), to: utc("12-04T13:00:00") });
    expect(inSydney).toEqual([
      { date: "2026-12-03", leads: 2, bookings: 0 },
      { date: "2026-12-04", leads: 0, bookings: 2 },
    ]);
  });

  it("keeps every day exactly once across a daylight-saving change", async () => {
    // Clocks in New York go forward on March 8, 2026 and back on November 1, 2026.
    const spring = lastDaysRange("America/New_York", 4, new Date("2026-03-09T16:00:00Z"));
    expect(spring).toEqual({ from: new Date("2026-03-06T05:00:00Z"), to: new Date("2026-03-10T04:00:00Z") });
    expect((await timeline({ id: acme.id, timezone: "America/New_York" }, spring)).map((d) => d.date)).toEqual(["2026-03-06", "2026-03-07", "2026-03-08", "2026-03-09"]);

    const autumn = lastDaysRange("America/New_York", 3, new Date("2026-11-02T16:00:00Z"));
    expect(autumn).toEqual({ from: new Date("2026-10-31T04:00:00Z"), to: new Date("2026-11-03T05:00:00Z") });
    expect((await timeline({ id: acme.id, timezone: "America/New_York" }, autumn)).map((d) => d.date)).toEqual(["2026-10-31", "2026-11-01", "2026-11-02"]);
  });

  it("is empty for an empty or backwards range and survives an unknown time zone", async () => {
    expect(await timeline(acme, { from: WEEK.to, to: WEEK.from })).toEqual([]);
    expect(await timeline(acme, { from: WEEK.from, to: WEEK.from })).toEqual([]);
    const fallback = await timeline({ id: acme.id, timezone: "Mars/Olympus" }, { from: utc("12-02T00:00:00"), to: utc("12-03T00:00:00") });
    expect(fallback).toEqual([{ date: "2026-12-02", leads: 1, bookings: 0 }]);
  });

  it("shows the rival only its own days", async () => {
    const days = await timeline(rival, WEEK);
    expect(days.filter((d) => d.leads || d.bookings)).toEqual([{ date: "2026-12-03", leads: 2, bookings: 2 }]);
  });
});

describe("lastDaysRange", () => {
  it("covers whole local days ending with today", () => {
    // 20:00 UTC on Dec 7 is noon in Los Angeles.
    expect(lastDaysRange("America/Los_Angeles", 7, new Date("2026-12-07T20:00:00Z"))).toEqual(WEEK);
    // 03:00 UTC on Dec 8 is still Dec 7 in Los Angeles.
    expect(lastDaysRange("America/Los_Angeles", 7, new Date("2026-12-08T03:00:00Z"))).toEqual(WEEK);
    expect(lastDaysRange("America/Los_Angeles", 1, new Date("2026-12-07T20:00:00Z"))).toEqual({ from: utc("12-07T08:00:00"), to: utc("12-08T08:00:00") });
  });
});
