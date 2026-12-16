import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Business, Link, Post } from "@/server/db/schema";
import { bySource, byPost, funnel, lastDaysRange, responseTimes, timeline, type DateRange } from "@/server/analytics/queries";
import { createLink } from "@/server/links/service";
import { addEvents, createBooking, createLead, createPost, createTenant } from "./helpers";

/**
 * Harder data than queries.test.ts: missing and dangling sources, bookings
 * cancelled, rebooked, rescheduled and doubled, one visitor seen fifty times,
 * rows exactly on the range edges, time zones either side of midnight UTC,
 * daylight-saving days, empty and two-year ranges, and a second business
 * whose rows overlap the first one's on purpose.
 *
 * Main business "la" (America/Los_Angeles), week of Dec 1 to Dec 7 local:
 *
 * Posts    pA facebook, published Dec 2 18:00Z      pIg instagram, published Dec 6 18:00Z
 * Links    fbA = pA on facebook, bioIg = instagram profile link
 * Clicks   fbA at the first instant (counted), fbA at the end instant (not), bioIg x2 Dec 3
 * Views    "same-visitor-1" x50, "visitor-b" at the first instant -> 2;  "visitor-c" at the end instant -> not counted
 * Starts   "same-visitor-1" x5 -> 1
 *
 * Lead  created (UTC)        local day  source                         bookings                                       outcome
 *   L1  Dec 1 08:00:00       Dec 1      none                           (a rival-owned row pointing at L1: ignored)    new
 *   L2  Dec 2 09:00          Dec 2      facebook exact, deleted post   confirmed Dec 2 10:00Z (Dec 2)                 won $300
 *   L3  Dec 3 10:00          Dec 3      instagram bio, no post         cancelled Dec 3 12:00Z                         new
 *   L4  Dec 3 17:00          Dec 3      none                           cancelled Dec 3 18:00Z, confirmed Dec 5 18:00Z new
 *   L5  Dec 4 00:30          Dec 3      facebook exact pA              confirmed Dec 4 01:00Z (Dec 3), rescheduled    booked
 *   L6  Dec 4 19:00          Dec 4      facebook exact pA              visit Dec 4 20:00Z, job Dec 6 20:00Z           won $8,000
 *   L7  Dec 7 19:00          Dec 7      none                           no-show Dec 7 20:00Z                           booked
 *   L9  Dec 8 07:59:59       Dec 7      instagram modeled pIg          -                                              new
 *   L8  Dec 8 08:00:00       -          the end instant: excluded      confirmed                                      won
 */
const WEEK: DateRange = { from: new Date("2026-12-01T08:00:00Z"), to: new Date("2026-12-08T08:00:00Z") };
const utc = (text: string) => new Date(`${text}Z`);
const none = { leads: 0, bookings: 0, won: 0, revenueCents: 0 };

let la: Business;
let rival: Business;
let pA: Post;
let pIg: Post;
let fbA: Link;
let bioIg: Link;

beforeAll(async () => {
  const db = await getDb();
  la = await createTenant("Edge Roofing", { timezone: "America/Los_Angeles" });
  rival = await createTenant("Overlap Roofing", { timezone: "America/Los_Angeles" });

  pA = await createPost(la, { platforms: ["facebook"], publishedAt: utc("2026-12-02T18:00:00") });
  pIg = await createPost(la, { platforms: ["instagram"], publishedAt: utc("2026-12-06T18:00:00") });
  fbA = await createLink({ businessId: la.id, postId: pA.id, platform: "facebook" });
  bioIg = await createLink({ businessId: la.id, platform: "instagram", label: "bio" });

  await addEvents(la, "link_click", WEEK.from, [{ linkCode: fbA.code }]);
  await addEvents(la, "link_click", WEEK.to, [{ linkCode: fbA.code }]);
  await addEvents(la, "link_click", utc("2026-12-03T20:00:00"), [{ linkCode: bioIg.code }, { linkCode: bioIg.code }]);
  for (let i = 0; i < 50; i++) await addEvents(la, "form_view", new Date(WEEK.from.getTime() + i * 3 * 3_600_000), [{ visitorId: "same-visitor-1" }]);
  await addEvents(la, "form_view", WEEK.from, [{ visitorId: "visitor-b" }]);
  await addEvents(la, "form_view", WEEK.to, [{ visitorId: "visitor-c" }]);
  await addEvents(la, "form_start", utc("2026-12-02T10:00:00"), Array.from({ length: 5 }, () => ({ visitorId: "same-visitor-1" })));

  const l1 = await createLead(la, { createdAt: utc("2026-12-01T08:00:00") });

  const l2 = await createLead(la, {
    createdAt: utc("2026-12-02T09:00:00"),
    status: "won",
    wonValueCents: 30_000,
    source: { code: fbA.code, platform: "facebook", postId: "pst_deletedLongAgo00000", confidence: "exact" },
  });
  await createBooking(l2, { createdAt: utc("2026-12-02T10:00:00") });

  const l3 = await createLead(la, { createdAt: utc("2026-12-03T10:00:00"), source: { code: bioIg.code, platform: "instagram", postId: null, confidence: null } });
  await createBooking(l3, { createdAt: utc("2026-12-03T12:00:00"), status: "canceled" });

  const l4 = await createLead(la, { createdAt: utc("2026-12-03T17:00:00") });
  await createBooking(l4, { createdAt: utc("2026-12-03T18:00:00"), status: "canceled" });
  await createBooking(l4, { createdAt: utc("2026-12-05T18:00:00") });

  const l5 = await createLead(la, { createdAt: utc("2026-12-04T00:30:00"), status: "booked", source: { code: fbA.code, platform: "facebook", postId: pA.id, confidence: "exact" } });
  const moved = await createBooking(l5, { createdAt: utc("2026-12-04T01:00:00") });
  // Rescheduling moves the same row (see booking/service.ts): it must stay one booking made on Dec 3.
  await db.update(schema.bookings).set({ startsAt: utc("2026-12-12T17:00:00"), endsAt: utc("2026-12-12T18:00:00"), updatedAt: utc("2026-12-06T09:00:00") }).where(eq(schema.bookings.id, moved.id));

  const l6 = await createLead(la, {
    createdAt: utc("2026-12-04T19:00:00"),
    status: "won",
    wonValueCents: 800_000,
    source: { code: fbA.code, platform: "facebook", postId: pA.id, confidence: "exact" },
  });
  await createBooking(l6, { createdAt: utc("2026-12-04T20:00:00"), status: "completed" });
  await createBooking(l6, { createdAt: utc("2026-12-06T20:00:00") });

  const l7 = await createLead(la, { createdAt: utc("2026-12-07T19:00:00"), status: "booked" });
  await createBooking(l7, { createdAt: utc("2026-12-07T20:00:00"), status: "no_show" });

  await createLead(la, { createdAt: utc("2026-12-08T07:59:59"), source: { code: bioIg.code, platform: "instagram", postId: pIg.id, confidence: "modeled" } });

  const l8 = await createLead(la, { createdAt: WEEK.to, status: "won", wonValueCents: 999_999, source: { code: fbA.code, platform: "facebook", postId: pA.id, confidence: "exact" } });
  await createBooking(l8, { createdAt: new Date(WEEK.to.getTime() + 60_000) });

  // The rival overlaps on purpose: the same visitor id, a lead that names Acme's post, a click row naming
  // Acme's link, and a booking row of its own that points at Acme's lead L1.
  for (let i = 0; i < 10; i++) await addEvents(rival, "form_view", utc("2026-12-03T10:00:00"), [{ visitorId: "same-visitor-1" }]);
  await addEvents(rival, "link_click", utc("2026-12-03T10:00:00"), [{ linkCode: fbA.code }, { linkCode: bioIg.code }]);
  const crossed = await createLead(rival, { createdAt: utc("2026-12-03T11:00:00"), status: "won", wonValueCents: 50_000, source: { code: fbA.code, platform: "facebook", postId: pA.id, confidence: "exact" } });
  await createBooking(crossed, { createdAt: utc("2026-12-03T12:00:00") });
  await createBooking({ ...l1, businessId: rival.id }, { createdAt: utc("2026-12-03T12:00:00") });
});

afterAll(async () => {
  await closeDb();
});

describe("a week with awkward data", () => {
  it("counts the funnel: one visitor seen fifty times is one view, edges are half-open, cancelled bookings are no bookings", async () => {
    expect(await funnel(la.id, WEEK)).toMatchObject({
      clicks: 3,
      formViews: 2,
      formStarts: 1,
      leads: 8,
      estimatesSent: 0,
      estimatesViewed: 0,
      // L2, L4 (rebooked), L5 (rescheduled, once), L6 (visit and job, once), L7 (no-show was on the calendar).
      bookings: 5,
      jobsWon: 2,
      wonRevenueCents: 830_000,
    });
  });

  it("groups sources, keeping a lead whose post was deleted and a lead with no source", async () => {
    expect(await bySource(la.id, WEEK)).toEqual([
      {
        platform: "facebook",
        clicks: 1,
        postClicks: 1,
        leads: 3,
        bookings: 3,
        won: 2,
        revenueCents: 830_000,
        exact: { leads: 3, bookings: 3, won: 2, revenueCents: 830_000 },
        modeled: none,
      },
      { platform: "direct", clicks: 0, postClicks: 0, leads: 3, bookings: 2, won: 0, revenueCents: 0, exact: none, modeled: none },
      {
        platform: "instagram",
        clicks: 2,
        postClicks: 0,
        leads: 2,
        bookings: 0,
        won: 0,
        revenueCents: 0,
        exact: none,
        modeled: { leads: 1, bookings: 0, won: 0, revenueCents: 0 },
      },
    ]);
  });

  it("lists only posts that exist, and never credits one business's post with another's lead", async () => {
    const posts = await byPost(la.id, WEEK);
    expect(posts.map((p) => [p.postId, p.clicks, p.leads, p.exactLeads, p.modeledLeads, p.bookings, p.won, p.revenueCents])).toEqual([
      [pIg.id, 0, 1, 0, 1, 0, 0, 0],
      [pA.id, 1, 2, 2, 0, 2, 1, 800_000],
    ]);
  });

  it("puts each booked request on the day of its first live booking, once", async () => {
    expect(await timeline(la, WEEK)).toEqual([
      { date: "2026-12-01", leads: 1, bookings: 0 },
      { date: "2026-12-02", leads: 1, bookings: 1 },
      { date: "2026-12-03", leads: 3, bookings: 1 },
      { date: "2026-12-04", leads: 1, bookings: 1 },
      { date: "2026-12-05", leads: 0, bookings: 1 },
      // L6's second booking (the job) was made today; L6 was already counted on Dec 4.
      { date: "2026-12-06", leads: 0, bookings: 0 },
      { date: "2026-12-07", leads: 2, bookings: 1 },
    ]);
  });

  it("adds the timeline up to the funnel", async () => {
    const [days, totals] = await Promise.all([timeline(la, WEEK), funnel(la.id, WEEK)]);
    expect(days.reduce((n, d) => n + d.leads, 0)).toBe(totals.leads);
    expect(days.reduce((n, d) => n + d.bookings, 0)).toBe(totals.bookings);
  });

  it("gives the overlapping business only its own rows", async () => {
    expect(await funnel(rival.id, WEEK)).toMatchObject({ clicks: 0, formViews: 1, formStarts: 0, leads: 1, bookings: 1, jobsWon: 1, wonRevenueCents: 50_000 });
    expect(await bySource(rival.id, WEEK)).toEqual([
      { platform: "facebook", clicks: 0, postClicks: 0, leads: 1, bookings: 1, won: 1, revenueCents: 50_000, exact: { leads: 1, bookings: 1, won: 1, revenueCents: 50_000 }, modeled: none },
    ]);
    // Its lead names Acme's post; that post is not the rival's to list.
    expect(await byPost(rival.id, WEEK)).toEqual([]);
    expect((await timeline(rival, WEEK)).filter((d) => d.leads || d.bookings)).toEqual([{ date: "2026-12-03", leads: 1, bookings: 1 }]);
  });
});

describe("a lead that names a post but no confidence", () => {
  it("is neither an exact nor a modeled lead of that post", async () => {
    const legacy = await createTenant("Legacy Gutters");
    const post = await createPost(legacy, { platforms: ["facebook"], publishedAt: utc("2026-12-02T18:00:00") });
    await createLead(legacy, { createdAt: utc("2026-12-03T18:00:00"), source: { platform: "facebook", postId: post.id } });
    expect(await byPost(legacy.id, WEEK)).toMatchObject([{ postId: post.id, leads: 1, exactLeads: 0, modeledLeads: 0 }]);
  });
});

describe("an empty range", () => {
  const empty = { from: WEEK.from, to: WEEK.from };

  it("has nothing in it", async () => {
    expect(await funnel(la.id, empty)).toMatchObject({ clicks: 0, formViews: 0, formStarts: 0, leads: 0, bookings: 0, jobsWon: 0, wonRevenueCents: 0 });
    expect(await bySource(la.id, empty)).toEqual([]);
    expect(await byPost(la.id, empty)).toEqual([]);
    expect(await responseTimes(la.id, empty)).toEqual({ medianSecondsToEstimate: null, estimateSamples: 0, medianMinutesToFirstAction: null, firstActionSamples: 0 });
    expect(await timeline(la, empty)).toEqual([]);
  });
});

describe("time zones around midnight UTC", () => {
  const STAMPS = ["2026-12-02T00:00:00", "2026-12-02T07:59:59", "2026-12-02T08:00:00", "2026-12-02T09:59:59", "2026-12-02T10:00:00"];
  let pacific: Business;
  let honolulu: Business;

  beforeAll(async () => {
    pacific = await createTenant("Midnight LA Decks", { timezone: "America/Los_Angeles" });
    honolulu = await createTenant("Midnight Honolulu Decks", { timezone: "Pacific/Honolulu" });
    for (const business of [pacific, honolulu]) for (const stamp of STAMPS) await createLead(business, { createdAt: utc(stamp) });
  });

  it("splits the same instants into different local days", async () => {
    // Los Angeles is UTC-8: 08:00Z is local midnight. Honolulu is UTC-10 all year: 10:00Z is.
    const range = { from: utc("2026-12-01T00:00:00"), to: utc("2026-12-03T00:00:00") };
    expect((await timeline(pacific, lastDaysRange(pacific.timezone, 2, utc("2026-12-02T20:00:00")))).filter((d) => d.leads)).toEqual([
      { date: "2026-12-01", leads: 2, bookings: 0 },
      { date: "2026-12-02", leads: 3, bookings: 0 },
    ]);
    expect((await timeline(honolulu, lastDaysRange(honolulu.timezone, 2, utc("2026-12-02T20:00:00")))).filter((d) => d.leads)).toEqual([
      { date: "2026-12-01", leads: 4, bookings: 0 },
      { date: "2026-12-02", leads: 1, bookings: 0 },
    ]);
    expect((await funnel(pacific.id, range)).leads).toBe(5);
  });

  it("starts today at local midnight", async () => {
    // 12:00Z on Dec 2 is 04:00 in Los Angeles and 02:00 in Honolulu: both already on Dec 2.
    const now = utc("2026-12-02T12:00:00");
    const laToday = lastDaysRange(pacific.timezone, 1, now);
    const hnlToday = lastDaysRange(honolulu.timezone, 1, now);
    expect(laToday).toEqual({ from: utc("2026-12-02T08:00:00"), to: utc("2026-12-03T08:00:00") });
    expect(hnlToday).toEqual({ from: utc("2026-12-02T10:00:00"), to: utc("2026-12-03T10:00:00") });
    expect((await funnel(pacific.id, laToday)).leads).toBe(3);
    expect((await funnel(honolulu.id, hnlToday)).leads).toBe(1);
  });

  it("treats a nonsensical day count as one day", () => {
    const now = utc("2026-12-02T12:00:00");
    expect(lastDaysRange("Pacific/Honolulu", Number.NaN, now)).toEqual(lastDaysRange("Pacific/Honolulu", 1, now));
    expect(lastDaysRange("Pacific/Honolulu", -5, now)).toEqual(lastDaysRange("Pacific/Honolulu", 1, now));
  });
});

describe("daylight-saving days in Los Angeles", () => {
  let dst: Business;

  beforeAll(async () => {
    dst = await createTenant("Daylight Doors", { timezone: "America/Los_Angeles" });
    // March 8, 2026: 02:00 PST jumps to 03:00 PDT, so the local day is 23 hours long.
    for (const stamp of ["2026-03-08T09:30:00", "2026-03-08T10:30:00", "2026-03-09T06:59:59", "2026-03-09T07:00:00"]) await createLead(dst, { createdAt: utc(stamp) });
    // November 1, 2026: 02:00 PDT falls back to 01:00 PST, so the local day is 25 hours long.
    for (const stamp of ["2026-11-01T06:59:59", "2026-11-01T07:00:00", "2026-11-02T07:30:00", "2026-11-02T08:00:00"]) await createLead(dst, { createdAt: utc(stamp) });
  });

  it("gives the short spring day its 23 hours", async () => {
    const range = lastDaysRange(dst.timezone, 3, utc("2026-03-09T18:00:00"));
    expect(range).toEqual({ from: utc("2026-03-07T08:00:00"), to: utc("2026-03-10T07:00:00") });
    expect(await timeline(dst, range)).toEqual([
      { date: "2026-03-07", leads: 0, bookings: 0 },
      { date: "2026-03-08", leads: 3, bookings: 0 },
      { date: "2026-03-09", leads: 1, bookings: 0 },
    ]);
  });

  it("gives the long autumn day its 25 hours", async () => {
    const range = lastDaysRange(dst.timezone, 2, utc("2026-11-02T18:00:00"));
    expect(range).toEqual({ from: utc("2026-11-01T07:00:00"), to: utc("2026-11-03T08:00:00") });
    expect(await timeline(dst, range)).toEqual([
      // 07:00Z is local midnight (PDT); 07:30Z on Nov 2 is 23:30 PST, still Nov 1.
      { date: "2026-11-01", leads: 2, bookings: 0 },
      { date: "2026-11-02", leads: 1, bookings: 0 },
    ]);
    expect((await funnel(dst.id, range)).leads).toBe(3);
  });
});

describe("a two-year range", () => {
  const TWO_YEARS: DateRange = { from: utc("2025-01-01T08:00:00"), to: utc("2027-01-01T08:00:00") };
  const LEADS = 4000;
  const EVENTS = 30_000;
  let bulk: Business;
  let noise: Business;

  /** Leads spread over the two years, every fifth booked, every tenth won for $1,000, every 50th spam. */
  async function seed(business: Business, link: Link): Promise<void> {
    const db = await getDb();
    const span = TWO_YEARS.to.getTime() - TWO_YEARS.from.getTime();
    await db.execute(sql`
      insert into leads (id, business_id, public_token, status, name, email, service_name, source, won_value_cents, created_at)
      select ${business.id}::text || '_led_' || g, ${business.id}::text, ${business.id}::text || '_tok_' || g,
        case when g % 50 = 0 then 'spam' when g % 10 = 0 then 'won' else 'new' end,
        'Homeowner', 'h' || g || '@example.com', 'Roof repair',
        case when g % 2 = 0 then jsonb_build_object('platform', 'facebook', 'code', ${link.code}::text) else '{}'::jsonb end,
        case when g % 10 = 0 then 100000 else null end,
        ${TWO_YEARS.from.toISOString()}::timestamptz + g * ${span / LEADS}::bigint * interval '1 millisecond'
      from generate_series(0, ${LEADS - 1}::int) g`);
    await db.execute(sql`
      insert into bookings (id, business_id, lead_id, status, starts_at, ends_at, timezone, manage_token, created_at)
      select l.id || '_bkg', l.business_id, l.id, 'confirmed', l.created_at + interval '3 days', l.created_at + interval '3 days 1 hour', 'America/Los_Angeles', l.id || '_mt', l.created_at + interval '1 hour'
      from leads l where l.business_id = ${business.id}::text and (substring(l.id from '_led_(\\d+)$'))::int % 5 = 0`);
    await db.execute(sql`
      insert into events (business_id, type, link_code, visitor_id, created_at)
      select ${business.id}::text, case when g % 3 = 0 then 'link_click' else 'form_view' end,
        case when g % 3 = 0 then ${link.code}::text else null end,
        case when g % 3 = 0 then null else 'visitor-' || (g % 5000) end,
        ${TWO_YEARS.from.toISOString()}::timestamptz + g * ${span / EVENTS}::bigint * interval '1 millisecond'
      from generate_series(0, ${EVENTS - 1}::int) g`);
  }

  beforeAll(async () => {
    bulk = await createTenant("Bulk Builders", { timezone: "America/Los_Angeles" });
    noise = await createTenant("Noisy Neighbours", { timezone: "America/Los_Angeles" });
    await seed(bulk, await createLink({ businessId: bulk.id, platform: "facebook" }));
    await seed(noise, await createLink({ businessId: noise.id, platform: "facebook" }));
  }, 60_000);

  it("answers every query quickly with the right totals", async () => {
    const timed = async <T,>(run: () => Promise<T>): Promise<T> => {
      const started = performance.now();
      const result = await run();
      // The in-memory test database is far slower than PostgreSQL; this still catches row-by-row work in JavaScript.
      expect(performance.now() - started).toBeLessThan(3000);
      return result;
    };
    // Leads: 4000 minus 80 spam. Booked: multiples of 5 that are not spam (800 - 80). Won: multiples of 10 that are not spam (400 - 80).
    expect(await timed(() => funnel(bulk.id, TWO_YEARS))).toMatchObject({ clicks: 10_000, formViews: 5000, leads: 3920, bookings: 720, jobsWon: 320, wonRevenueCents: 32_000_000 });
    const sources = await timed(() => bySource(bulk.id, TWO_YEARS));
    expect(sources.map((s) => [s.platform, s.clicks, s.leads])).toEqual([
      // Odd leads have no source (2000); even ones came from Facebook, less the 80 spam (all even).
      ["direct", 0, 2000],
      ["facebook", 10_000, 1920],
    ]);
    expect(await timed(() => byPost(bulk.id, TWO_YEARS))).toEqual([]);
    expect((await timed(() => responseTimes(bulk.id, TWO_YEARS))).estimateSamples).toBe(0);
    const days = await timed(() => timeline(bulk, TWO_YEARS));
    expect(days).toHaveLength(730);
    expect(days.reduce((n, d) => n + d.leads, 0)).toBe(3920);
    expect(days.reduce((n, d) => n + d.bookings, 0)).toBe(720);
  });
});
