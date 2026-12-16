/** Regression tests for defects found in the review of the leads screens. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, ne } from "drizzle-orm";
import { lineCents, scaled, type EstimateInput } from "@/lib/dto/leads";
import { newId } from "@/lib/ids";
import { closeDb, getDb, schema } from "@/server/db/client";
import { estimateLeadJob } from "@/server/leads/estimate-job";
import { leadDetail, listLeads } from "@/server/leads/dashboard";
import { PATCH as patchLead } from "@/app/api/app/leads/[id]/route";
import { POST as saveRoute } from "@/app/api/app/leads/[id]/estimate/route";
import { POST as sendRoute } from "@/app/api/app/leads/[id]/estimate/send/route";
import { POST as recalcRoute } from "@/app/api/app/leads/[id]/estimate/recalculate/route";
import { GET as emailRoute } from "@/app/api/app/leads/[id]/emails/[emailId]/route";
import { call, createTenant, dateIn, seedLead, type Tenant } from "./helpers";

vi.mock("@/server/jobs/worker", async (original) => ({ ...(await original<typeof import("@/server/jobs/worker")>()), workerRunning: () => true }));

let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  acme = await createTenant("Acme Roofing");
  rival = await createTenant("Rival Roofing");
});

afterAll(closeDb);

type Line = EstimateInput["lineItems"][number];

function body(lineItems: Line[], overrides: Partial<EstimateInput> = {}): EstimateInput {
  return { lineItems, summary: "", included: [], canChange: [], assumptions: [], timeline: "", validUntil: dateIn(10), ...overrides };
}

const line = (quantity: number, low: number, high: number, name = "Work"): Line => ({ name, description: "", quantity, unitLabel: "each", unitLowDollars: low, unitHighDollars: high });

const save = (leadId: string, input: unknown, cookie = acme.cookie) =>
  call<{ estimate: { version: number; lowCents: number; highCents: number } }>(saveRoute, { method: "POST", path: `/api/app/leads/${leadId}/estimate`, params: { id: leadId }, cookie, body: input });
const send = (leadId: string) => call<{ alreadySent: boolean; status: string }>(sendRoute, { method: "POST", path: `/api/app/leads/${leadId}/estimate/send`, params: { id: leadId }, cookie: acme.cookie });
const recalc = (leadId: string) => call(recalcRoute, { method: "POST", path: `/api/app/leads/${leadId}/estimate/recalculate`, params: { id: leadId }, cookie: acme.cookie });
const patch = (leadId: string, input: unknown) => call<{ status: string }>(patchLead, { method: "PATCH", path: `/api/app/leads/${leadId}`, params: { id: leadId }, cookie: acme.cookie, body: input });

async function estimatesOf(leadId: string) {
  const db = await getDb();
  return db.select().from(schema.estimates).where(eq(schema.estimates.leadId, leadId)).orderBy(schema.estimates.version);
}

async function estimateEmails(leadId: string) {
  const db = await getDb();
  return db.select().from(schema.emails).where(and(eq(schema.emails.leadId, leadId), eq(schema.emails.kind, "estimate_ready")));
}

async function sentEvents(leadId: string) {
  const db = await getDb();
  return db.select().from(schema.events).where(and(eq(schema.events.leadId, leadId), eq(schema.events.type, "estimate_sent")));
}

describe("money without floating-point drift", () => {
  it("rounds line totals half up from the decimal figures typed", () => {
    // 0.29 x 50 cents is 14.5 cents; in binary floating point it is 14.4999… and used to round to 14.
    expect(lineCents({ quantity: 0.29, unitLowDollars: 0.5, unitHighDollars: 0.5 })).toMatchObject({ totalLowCents: 15, totalHighCents: 15 });
    // $1.005 is 101 cents, not 100.
    expect(lineCents({ quantity: 1, unitLowDollars: 1.005, unitHighDollars: 19.99 })).toMatchObject({ unitLowCents: 101, unitHighCents: 1999 });
    expect(lineCents({ quantity: 0.1 + 0.2, unitLowDollars: 0.1 + 0.2, unitHighDollars: 100 })).toMatchObject({ quantity: 0.3, unitLowCents: 30, totalLowCents: 9, totalHighCents: 3000 });
    expect(scaled(1e-7, 2)).toBe(0);
    expect(scaled(1e21, 2)).toBe(1e23);
  });

  it("keeps three-decimal quantities as typed and stores whole cents", async () => {
    const { lead } = await seedLead(acme.business, {}, {});
    const res = await save(lead.id, body([line(2.375, 40, 60), line(1.005, 1.005, 1.005)]));
    expect(res.status).toBe(200);
    const current = (await estimatesOf(lead.id)).at(-1)!;
    expect(current.lineItems.map((i) => [i.quantity, i.unitLowCents, i.totalLowCents, i.totalHighCents])).toEqual([
      [2.375, 4_000, 9_500, 14_250],
      [1.005, 101, 102, 102],
    ]);
    for (const item of current.lineItems) expect(Number.isInteger(item.totalLowCents) && Number.isInteger(item.totalHighCents)).toBe(true);
  });

  it("never shows a low figure above the contractor's own total", async () => {
    const { lead } = await seedLead(acme.business, {}, {});
    // $10 to $40 used to be rounded up to $25 to $50.
    const res = await save(lead.id, body([line(1, 10, 40)]));
    expect(res.data.estimate.lowCents).toBeLessThanOrEqual(1_000);
    expect(res.data.estimate.highCents).toBeGreaterThanOrEqual(4_000);
  });

  it("refuses a quantity that would be stored as zero", async () => {
    const { lead } = await seedLead(acme.business, {}, {});
    const res = await save(lead.id, body([line(0.0001, 10, 20)]));
    expect(res.status).toBe(400);
    expect(res.error?.fields?.["lineItems.0.quantity"]).toMatch(/above zero/);
  });

  it("stores a won job value in exact cents and refuses one that rounds to nothing", async () => {
    const { lead } = await seedLead(acme.business, { status: "viewed" }, {});
    const tiny = await patch(lead.id, { outcome: { kind: "won", valueDollars: 0.001 } });
    expect(tiny.status).toBe(400);
    expect(tiny.error?.fields?.["outcome.valueDollars"]).toMatch(/above zero/);
    expect((await patch(lead.id, { outcome: { kind: "won", valueDollars: 1234.005 } })).status).toBe(200);
    const db = await getDb();
    const [after] = await db.select().from(schema.leads).where(eq(schema.leads.id, lead.id));
    expect(after.wonValueCents).toBe(123_401);
  });
});

describe("editor messages", () => {
  it("reports an over-long line in a list on the list's own field", async () => {
    const { lead } = await seedLead(acme.business, {}, {});
    const res = await save(lead.id, body([line(1, 10, 20)], { included: ["ok", "x".repeat(201)] }));
    expect(res.status).toBe(400);
    expect(Object.keys(res.error?.fields ?? {})).toEqual(["included"]);
  });

  it("answers 10,000 characters of notes with a message on the notes field", async () => {
    const { lead } = await seedLead(acme.business, { notes: "before" }, {});
    const res = await patch(lead.id, { notes: "n".repeat(10_000) });
    expect(res.status).toBe(400);
    expect(res.error?.fields?.notes).toMatch(/5,000/);
    expect((await patch(lead.id, { notes: "n".repeat(5_000) })).status).toBe(200);
  });
});

describe("sending at the same time as something else", () => {
  it("records one send when the button is pressed three times at once", async () => {
    const { lead } = await seedLead(acme.business, { status: "needs_review" }, {});
    const results = await Promise.all([send(lead.id), send(lead.id), send(lead.id)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(results.filter((r) => !r.data.alreadySent)).toHaveLength(1);
    expect(await estimateEmails(lead.id)).toHaveLength(1);
    expect(await sentEvents(lead.id)).toHaveLength(1);
  });

  it("never leaves a replaced version marked as sent when a save and a send cross", async () => {
    const { lead } = await seedLead(acme.business, { status: "needs_review" }, {});
    await Promise.all([send(lead.id), save(lead.id, body([line(1, 700, 900)])), send(lead.id)]);
    const estimates = await estimatesOf(lead.id);
    expect(estimates.filter((e) => e.status !== "superseded")).toHaveLength(1);
    // One email per version that was ever sent, and every sent version but the newest was replaced afterwards.
    const emails = await estimateEmails(lead.id);
    const everSent = estimates.filter((e) => e.sentAt !== null);
    expect(emails.map((e) => e.dedupeKey).sort()).toEqual(everSent.map((e) => `estimate:${e.id}`).sort());
  });

  it("cannot produce two sent versions when a recalculation crosses a send", async () => {
    const { lead } = await seedLead(acme.business, { status: "needs_review", serviceId: null, serviceName: "Basement finishing" }, {});
    const [sent, recalculated] = await Promise.all([send(lead.id), recalc(lead.id)]);
    expect(sent.status).toBe(200);
    expect(recalculated.status).toBe(200);
    await estimateLeadJob(lead.id);
    const db = await getDb();
    const current = await db
      .select()
      .from(schema.estimates)
      .where(and(eq(schema.estimates.leadId, lead.id), ne(schema.estimates.status, "superseded")));
    expect(current).toHaveLength(1);
    expect((await estimatesOf(lead.id)).filter((e) => e.status === "sent").length).toBeLessThanOrEqual(1);
  });

  it("does not queue follow-ups for a request whose follow-ups were already stopped", async () => {
    const { lead } = await seedLead(acme.business, { status: "booked", followUpStoppedAt: new Date(), followUpStopReason: "booked" }, {});
    expect((await send(lead.id)).status).toBe(200);
    const db = await getDb();
    const jobs = await db.select().from(schema.jobs).where(and(eq(schema.jobs.type, "lead.follow_up"), eq(schema.jobs.status, "queued")));
    expect(jobs.filter((j) => j.payload.leadId === lead.id)).toHaveLength(0);
  });
});

describe("follow-up card after reopening", () => {
  it("explains that follow-ups stopped by an outcome stay stopped once the request is open again", async () => {
    const { lead } = await seedLead(acme.business, { status: "viewed" }, {});
    expect((await patch(lead.id, { outcome: { kind: "won", valueDollars: 500 } })).status).toBe(200);
    expect((await leadDetail(acme.business, lead.id))?.followUps.stoppedReason).toBe("You marked the request as won.");
    expect((await patch(lead.id, { outcome: { kind: "reopen" } })).status).toBe(200);
    expect((await leadDetail(acme.business, lead.id))?.followUps.stoppedReason).toBe("They ended when you marked the request as won, and do not restart after reopening.");
  });
});

describe("email preview isolation", () => {
  it("does not show another business's email through the caller's own request", async () => {
    const { lead: theirs } = await seedLead(acme.business);
    const { lead: mine } = await seedLead(rival.business);
    const db = await getDb();
    const emailId = newId("eml");
    await db.insert(schema.emails).values({ id: emailId, businessId: acme.business.id, leadId: theirs.id, kind: "estimate_ready", toEmail: theirs.email, fromEmail: "a@example.com", subject: "s", html: "<p>secret</p>", text: "secret" });
    const res = await call(emailRoute, { method: "GET", path: `/api/app/leads/${mine.id}/emails/${emailId}`, params: { id: mine.id, emailId }, cookie: rival.cookie });
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.data)).not.toContain("secret");
  });
});

describe("list cost", () => {
  it("issues the same number of queries for 3 rows as for 25", async () => {
    const tenant = await createTenant("Busy Roofing");
    const db = await getDb();
    const client = (db as unknown as { $client: { query: (...args: unknown[]) => Promise<unknown> } }).$client;
    const params = { tab: "all" as const, q: "", page: 1, spam: false };

    const count = async () => {
      const spy = vi.spyOn(client, "query");
      try {
        const page = await listLeads(tenant.business, params);
        return { queries: spy.mock.calls.length, rows: page.rows.length };
      } finally {
        spy.mockRestore();
      }
    };

    for (let i = 0; i < 3; i++) await seedLead(tenant.business, {}, {});
    const few = await count();
    for (let i = 0; i < 30; i++) await seedLead(tenant.business, {}, {});
    const many = await count();
    expect(few.rows).toBe(3);
    expect(many.rows).toBe(25);
    expect(few.queries).toBeGreaterThan(0);
    expect(many.queries).toBe(few.queries);
    expect(many.queries).toBeLessThanOrEqual(2);
  });
});
