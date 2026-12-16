import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { newId, newToken } from "@/lib/ids";
import { closeDb, getDb, schema } from "@/server/db/client";
import { listLeads, parseListParams } from "@/server/leads/dashboard";
import { createTenant, seedLead, type Tenant } from "./helpers";

let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  acme = await createTenant("Acme Roofing");
  rival = await createTenant("Rival Roofing");
});

afterAll(closeDb);

const all = { tab: "all" as const, q: "", page: 1, spam: false };

describe("parseListParams", () => {
  it("falls back to sensible defaults for missing or bad values", () => {
    expect(parseListParams({})).toEqual({ tab: "needs_you", q: "", page: 1, spam: false });
    expect(parseListParams({ tab: "nope", page: "-3", q: "  Dana  " })).toEqual({ tab: "needs_you", q: "Dana", page: 1, spam: false });
    expect(parseListParams({ tab: ["won", "lost"], page: "2" })).toMatchObject({ tab: "won", page: 2 });
  });

  it("shows spam only under All", () => {
    expect(parseListParams({ tab: "all", spam: "1" }).spam).toBe(true);
    expect(parseListParams({ tab: "open", spam: "1" }).spam).toBe(false);
  });
});

describe("grouping and counts", () => {
  beforeAll(async () => {
    const opened = { firstActionAt: new Date() };
    await seedLead(acme.business, { status: "new", name: "Nora New" });
    await seedLead(acme.business, { status: "needs_review", name: "Rita Review", ...opened }, {});
    await seedLead(acme.business, { status: "estimating", name: "Eli Estimating", ...opened });
    await seedLead(acme.business, { status: "estimate_sent", name: "Sam Sent", ...opened }, { status: "sent" });
    await seedLead(acme.business, { status: "viewed", name: "Vic Viewed" }, { status: "sent" });
    const booked = await seedLead(acme.business, { status: "booked", name: "Bea Booked", ...opened }, { status: "sent" });
    await seedLead(acme.business, { status: "won", name: "Will Won", wonValueCents: 1_200_000 });
    await seedLead(acme.business, { status: "lost", name: "Lou Lost" });
    await seedLead(acme.business, { status: "spam", name: "Spammy" });
    await seedLead(acme.business, { status: "needs_review", name: "Pat Unpriced", ...opened }, { totalLowCents: 0, totalHighCents: 0, lineItems: [] });
    await seedLead(rival.business, { status: "new", name: "Rival Customer" });

    const db = await getDb();
    await db.insert(schema.bookings).values({
      id: newId("bkg"),
      businessId: acme.business.id,
      leadId: booked.lead.id,
      startsAt: new Date("2030-03-05T14:00:00Z"),
      endsAt: new Date("2030-03-05T16:00:00Z"),
      timezone: "America/New_York",
      address: "1 Main St",
      manageToken: newToken(24),
    });
  });

  it("counts every tab for this business only", async () => {
    const page = await listLeads(acme.business, all);
    // Needs you: new, needs_review (twice) and the unopened viewed request.
    expect(page.counts).toEqual({ needs_you: 4, open: 3, booked: 1, won: 1, lost: 1, all: 9 });
    expect(page.spamCount).toBe(1);
    expect(page.rows.map((r) => r.name)).not.toContain("Rival Customer");
    expect(page.rows.map((r) => r.name)).not.toContain("Spammy");
  });

  it("puts unopened requests and estimates waiting for review under Needs you", async () => {
    const page = await listLeads(acme.business, { ...all, tab: "needs_you" });
    expect(page.rows.map((r) => r.name).sort()).toEqual(["Nora New", "Pat Unpriced", "Rita Review", "Vic Viewed"]);
    expect(page.rows.find((r) => r.name === "Vic Viewed")?.unopened).toBe(true);
    expect(page.rows.find((r) => r.name === "Rita Review")?.unopened).toBe(false);
  });

  it("lists spam only behind the filter", async () => {
    const page = await listLeads(acme.business, { ...all, spam: true });
    expect(page.rows.map((r) => r.name)).toEqual(["Spammy"]);
    expect(page.total).toBe(1);
  });

  it("carries the range, the booked time and the won value, and no range without a price", async () => {
    const page = await listLeads(acme.business, all);
    const byName = Object.fromEntries(page.rows.map((r) => [r.name, r]));
    expect(byName["Rita Review"].range).toEqual({ lowCents: 50_000, highCents: 90_000 });
    expect(byName["Pat Unpriced"].range).toBeNull();
    expect(byName["Nora New"].range).toBeNull();
    expect(byName["Bea Booked"].bookedLabel).toBe("Tue, Mar 5 · arrives 9–11 am");
    expect(byName["Will Won"].wonValueCents).toBe(1_200_000);
    expect(byName["Will Won"].unopened).toBe(false);
  });

  it("flags requests left unopened for more than 15 minutes", async () => {
    const fresh = await seedLead(acme.business, { status: "new", name: "Fresh Fran" }, null, 5);
    const page = await listLeads(acme.business, { ...all, q: "Fran" });
    expect(page.rows[0]).toMatchObject({ id: fresh.lead.id, unopened: true, overdue: false, ago: "5 minutes ago" });
    const nora = (await listLeads(acme.business, { ...all, q: "Nora" })).rows[0];
    expect(nora.overdue).toBe(true);
    const stale = await seedLead(acme.business, { status: "new", name: "Stale Stan" }, null, 72 * 60);
    expect((await listLeads(acme.business, { ...all, q: "Stan" })).rows[0]).toMatchObject({ unopened: true, overdue: false });
    await (await getDb()).delete(schema.leads).where(eq(schema.leads.id, stale.lead.id));
    const db = await getDb();
    await db.delete(schema.leads).where(eq(schema.leads.id, fresh.lead.id));
  });
});

describe("search", () => {
  let tenant: Tenant;

  beforeAll(async () => {
    tenant = await createTenant("Search Builders");
    await seedLead(tenant.business, { name: "Dana Reyes", email: "dana@example.com", phone: "5125550142", serviceName: "Gutter cleaning" });
    await seedLead(tenant.business, { name: "Omar Ali", email: "omar@sample.org", serviceName: "Roof replacement" });
    await seedLead(tenant.business, { name: "100% Real", email: "real@example.net", serviceName: "Siding" });
  });

  const search = async (q: string) => (await listLeads(tenant.business, { ...all, q })).rows.map((r) => r.name);

  it("matches name, email, phone and service, ignoring case", async () => {
    expect(await search("dana")).toEqual(["Dana Reyes"]);
    expect(await search("SAMPLE.ORG")).toEqual(["Omar Ali"]);
    expect(await search("(512) 555-01")).toEqual(["Dana Reyes"]);
    expect(await search("roof")).toEqual(["Omar Ali"]);
  });

  it("treats % and _ as plain characters", async () => {
    expect(await search("100%")).toEqual(["100% Real"]);
    expect(await search("%")).toEqual(["100% Real"]);
    expect(await search("_")).toEqual([]);
  });

  it("applies the search to the tab counts", async () => {
    const page = await listLeads(tenant.business, { ...all, q: "example" });
    expect(page.counts.all).toBe(2);
    expect(page.counts.needs_you).toBe(2);
  });
});

describe("paging", () => {
  let tenant: Tenant;

  beforeAll(async () => {
    tenant = await createTenant("Paging Painters");
    for (let i = 0; i < 30; i++) await seedLead(tenant.business, { name: `Lead ${String(i).padStart(2, "0")}` }, null, 100 - i);
  });

  it("returns 25 rows per page, newest first", async () => {
    const first = await listLeads(tenant.business, all);
    expect(first).toMatchObject({ page: 1, pageCount: 2, total: 30 });
    expect(first.rows).toHaveLength(25);
    expect(first.rows[0].name).toBe("Lead 29");
    expect(first.rows[24].name).toBe("Lead 05");

    const second = await listLeads(tenant.business, { ...all, page: 2 });
    expect(second.rows.map((r) => r.name)).toEqual(["Lead 04", "Lead 03", "Lead 02", "Lead 01", "Lead 00"]);
  });

  it("shows the last page for a page number past the end", async () => {
    const page = await listLeads(tenant.business, { ...all, page: 9 });
    expect(page.page).toBe(2);
    expect(page.rows).toHaveLength(5);
  });

  it("answers an empty tab with no rows and one page", async () => {
    const page = await listLeads(tenant.business, { ...all, tab: "won" });
    expect(page).toMatchObject({ page: 1, pageCount: 1, total: 0, rows: [] });
  });
});
