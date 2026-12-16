import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import type { EstimateInput } from "@/lib/dto/leads";
import { closeDb, getDb, schema } from "@/server/db/client";
import { estimateLeadJob } from "@/server/leads/estimate-job";
import { GET as pollRoute } from "@/app/api/app/leads/[id]/route";
import { POST as saveRoute } from "@/app/api/app/leads/[id]/estimate/route";
import { POST as sendRoute } from "@/app/api/app/leads/[id]/estimate/send/route";
import { POST as recalcRoute } from "@/app/api/app/leads/[id]/estimate/recalculate/route";
import { createTenant as createBareTenant } from "../media/helpers";
import { call, createTenant, dateIn, seedLead, type Tenant } from "./helpers";

// With the worker reported as running, recalculation only queues the job and the test runs it, so nothing races the assertions.
vi.mock("@/server/jobs/worker", async (original) => ({ ...(await original<typeof import("@/server/jobs/worker")>()), workerRunning: () => true }));

let acme: Tenant;

beforeAll(async () => {
  acme = await createTenant("Acme Roofing");
});

afterAll(closeDb);

async function estimatesOf(leadId: string) {
  const db = await getDb();
  return db.select().from(schema.estimates).where(eq(schema.estimates.leadId, leadId)).orderBy(schema.estimates.version);
}

async function leadOf(leadId: string) {
  const db = await getDb();
  const [lead] = await db.select().from(schema.leads).where(eq(schema.leads.id, leadId));
  return lead;
}

async function emailsOf(leadId: string, kind = "estimate_ready") {
  const db = await getDb();
  return db.select().from(schema.emails).where(and(eq(schema.emails.leadId, leadId), eq(schema.emails.kind, kind)));
}

function editorInput(overrides: Partial<EstimateInput> = {}): EstimateInput {
  return {
    lineItems: [
      { name: "Shingle repair", description: "Replace damaged shingles", quantity: 2.5, unitLabel: "per square", unitLowDollars: 100, unitHighDollars: 150 },
      { name: "Flashing", description: "", quantity: 1, unitLabel: "per job", unitLowDollars: 1234.56, unitHighDollars: 2000 },
    ],
    summary: "Repair the storm damage on the north slope.",
    included: ["Labor and materials", "", "Clean-up"],
    canChange: ["Rotten decking found once shingles are off"],
    assumptions: [],
    timeline: "About one day.",
    validUntil: dateIn(20),
    ...overrides,
  };
}

const save = (leadId: string, body: unknown, cookie = acme.cookie) => call<{ estimate: { version: number; lowCents: number; highCents: number } }>(saveRoute, { method: "POST", path: `/api/app/leads/${leadId}/estimate`, params: { id: leadId }, cookie, body });
const send = (leadId: string, cookie = acme.cookie) => call<{ alreadySent: boolean; status: string }>(sendRoute, { method: "POST", path: `/api/app/leads/${leadId}/estimate/send`, params: { id: leadId }, cookie });

describe("POST /api/app/leads/[id]/estimate", () => {
  it("computes line and estimate totals on the server and rounds the range", async () => {
    const { lead } = await seedLead(acme.business, { status: "needs_review" }, {});
    const res = await save(lead.id, editorInput());
    expect(res.status).toBe(200);
    // 2.5 x $100-$150 = $250-$375; plus $1,234.56-$2,000 = $1,484.56-$2,375; low rounds down to $50, high up to $100.
    expect(res.data.estimate).toMatchObject({ version: 2, lowCents: 145_000, highCents: 240_000 });

    const [first, second] = await estimatesOf(lead.id);
    expect(first.status).toBe("superseded");
    expect(second).toMatchObject({ version: 2, status: "pending_review", source: "manual", totalLowCents: 145_000, totalHighCents: 240_000, tiers: [] });
    expect(second.lineItems.map((i) => [i.quantity, i.unitLowCents, i.unitHighCents, i.totalLowCents, i.totalHighCents, i.basis])).toEqual([
      [2.5, 10_000, 15_000, 25_000, 37_500, "custom"],
      [1, 123_456, 200_000, 123_456, 200_000, "custom"],
    ]);
    expect(second.included).toEqual(["Labor and materials", "Clean-up"]);
    expect(second.exclusions).toEqual(["Rotten decking found once shingles are off"]);
  });

  it("keeps the options and the price-book label when the line items did not change", async () => {
    const { lead, estimate } = await seedLead(acme.business, { status: "needs_review" }, {});
    const item = estimate!.lineItems[0];
    const res = await save(lead.id, editorInput({ lineItems: [{ id: item.id, name: item.name, description: "", quantity: 1, unitLabel: "per job", unitLowDollars: 500, unitHighDollars: 900 }] }));
    expect(res.status).toBe(200);
    const latest = (await estimatesOf(lead.id)).at(-1)!;
    expect(latest.tiers).toEqual(estimate!.tiers);
    expect(latest.lineItems[0]).toMatchObject({ id: item.id, basis: "price_book", serviceKey: "roof_repair" });
  });

  it("drops the options once a price changes", async () => {
    const { lead, estimate } = await seedLead(acme.business, { status: "needs_review" }, {});
    const item = estimate!.lineItems[0];
    await save(lead.id, editorInput({ lineItems: [{ id: item.id, name: item.name, description: "", quantity: 1, unitLabel: "per job", unitLowDollars: 600, unitHighDollars: 900 }] }));
    const latest = (await estimatesOf(lead.id)).at(-1)!;
    expect(latest.tiers).toEqual([]);
    expect(latest.lineItems[0].basis).toBe("custom");
  });

  it("puts a request whose sent estimate was replaced back under review", async () => {
    const { lead } = await seedLead(acme.business, { status: "viewed" }, { status: "sent", sentAt: new Date() });
    await save(lead.id, editorInput());
    expect((await leadOf(lead.id)).status).toBe("needs_review");
    const booked = await seedLead(acme.business, { status: "booked" }, { status: "sent", sentAt: new Date() });
    await save(booked.lead.id, editorInput());
    expect((await leadOf(booked.lead.id)).status).toBe("booked");
  });

  it("numbers versions one after another", async () => {
    const { lead } = await seedLead(acme.business, {}, {});
    await save(lead.id, editorInput());
    await save(lead.id, editorInput());
    const versions = await estimatesOf(lead.id);
    expect(versions.map((v) => [v.version, v.status])).toEqual([
      [1, "superseded"],
      [2, "superseded"],
      [3, "pending_review"],
    ]);
  });

  it("rejects invalid input with a message per field", async () => {
    const { lead } = await seedLead(acme.business, {}, {});
    const line = editorInput().lineItems[0];
    const cases: [unknown, string][] = [
      [editorInput({ lineItems: [{ ...line, unitLowDollars: 200, unitHighDollars: 100 }] }), "lineItems.0.unitHighDollars"],
      [editorInput({ lineItems: [{ ...line, unitLowDollars: -1 }] }), "lineItems.0.unitLowDollars"],
      [editorInput({ lineItems: [{ ...line, quantity: 0 }] }), "lineItems.0.quantity"],
      [editorInput({ lineItems: [{ ...line, name: "  " }] }), "lineItems.0.name"],
      [editorInput({ lineItems: [] }), "lineItems"],
      [editorInput({ lineItems: Array.from({ length: 41 }, () => line) }), "lineItems"],
      [editorInput({ summary: "x".repeat(1201) }), "summary"],
      [editorInput({ included: Array.from({ length: 13 }, () => "item") }), "included"],
      [editorInput({ validUntil: "next week" }), "validUntil"],
      [editorInput({ validUntil: dateIn(-2) }), "validUntil"],
      [editorInput({ validUntil: dateIn(400) }), "validUntil"],
      [{ ...editorInput(), totalLowCents: 1 }, "_"],
    ];
    for (const [body, field] of cases) {
      const res = await save(lead.id, body);
      expect(res.status, field).toBe(400);
      expect(Object.keys(res.error?.fields ?? { _: "" }), field).toContain(field);
    }
    expect(await estimatesOf(lead.id)).toHaveLength(1);
  });

  it("accepts 40 line items", async () => {
    const { lead } = await seedLead(acme.business, {}, {});
    const line = editorInput().lineItems[0];
    const res = await save(lead.id, editorInput({ lineItems: Array.from({ length: 40 }, () => line) }));
    expect(res.status).toBe(200);
  });

  it("refuses while an automatic estimate is being prepared", async () => {
    const { lead } = await seedLead(acme.business, { status: "estimating" });
    const res = await save(lead.id, editorInput());
    expect(res.status).toBe(409);
  });
});

describe("POST /api/app/leads/[id]/estimate/send", () => {
  it("refuses an estimate without a price and says what to do", async () => {
    const { lead } = await seedLead(acme.business, { serviceName: "Basement finishing" }, { totalLowCents: 0, totalHighCents: 0, lineItems: [], tiers: [] });
    const res = await send(lead.id);
    expect(res.status).toBe(422);
    expect(res.error?.message).toMatch(/no price yet/i);
    expect(await emailsOf(lead.id)).toHaveLength(0);
  });

  it("passes on why a business without a mailing address cannot send yet", async () => {
    const bare = await createBareTenant("No Address Roofing");
    const { lead } = await seedLead(bare.business, { status: "needs_review" }, {});
    const res = await send(lead.id, bare.cookie);
    expect(res.status).toBe(400);
    expect(res.error?.message).toMatch(/mailing address/i);
    expect(await emailsOf(lead.id)).toHaveLength(0);
  });

  it("refuses when there is no estimate at all", async () => {
    const { lead } = await seedLead(acme.business);
    expect((await send(lead.id)).status).toBe(409);
  });

  it("emails the customer once, marks the estimate sent, moves the request on and schedules follow-ups", async () => {
    const { lead, estimate } = await seedLead(acme.business, { status: "needs_review" }, {});
    const first = await send(lead.id);
    expect(first.status).toBe(200);
    expect(first.data).toEqual({ alreadySent: false, status: "estimate_sent" });

    const second = await send(lead.id);
    expect(second.data.alreadySent).toBe(true);

    const emails = await emailsOf(lead.id);
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ toEmail: lead.email, dedupeKey: `estimate:${estimate!.id}` });
    expect(emails[0].text).toMatch(/\$500/);

    const [sent] = await estimatesOf(lead.id);
    expect(sent.status).toBe("sent");
    expect(sent.sentAt).not.toBeNull();
    const updated = await leadOf(lead.id);
    expect(updated.status).toBe("estimate_sent");
    expect(updated.firstActionAt).not.toBeNull();

    const db = await getDb();
    const followUps = await db.select().from(schema.jobs).where(eq(schema.jobs.type, "lead.follow_up"));
    expect(followUps.filter((j) => j.payload.leadId === lead.id).length).toBeGreaterThan(0);
  });

  it("sends one email when the button is pressed twice at once", async () => {
    const { lead } = await seedLead(acme.business, { status: "needs_review" }, {});
    const results = await Promise.all([send(lead.id), send(lead.id)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(await emailsOf(lead.id)).toHaveLength(1);
  });

  it("replaces the old version's follow-ups with the new version's", async () => {
    const { lead } = await seedLead(acme.business, { status: "needs_review" }, {});
    await send(lead.id);
    const db = await getDb();
    const queued = async () => (await db.select().from(schema.jobs).where(and(eq(schema.jobs.type, "lead.follow_up"), eq(schema.jobs.status, "queued")))).filter((j) => j.payload.leadId === lead.id);
    const first = await queued();
    expect(first.length).toBeGreaterThan(0);
    await save(lead.id, editorInput());
    expect(await queued()).toHaveLength(0);
    await send(lead.id);
    const second = await queued();
    expect(second).toHaveLength(first.length);
    expect(second.map((j) => j.id)).not.toEqual(first.map((j) => j.id));
  });

  it("sends one email per estimate version", async () => {
    const { lead } = await seedLead(acme.business, { status: "needs_review" }, {});
    await send(lead.id);
    await save(lead.id, editorInput());
    expect((await leadOf(lead.id)).status).toBe("needs_review");
    await send(lead.id);
    await send(lead.id);
    const emails = await emailsOf(lead.id);
    expect(emails).toHaveLength(2);
    expect(emails.some((e) => /\$1,450/.test(e.text))).toBe(true);
  });

  it("refuses a request marked as not real", async () => {
    const { lead } = await seedLead(acme.business, { status: "spam" }, {});
    expect((await send(lead.id)).status).toBe(409);
  });
});

describe("POST /api/app/leads/[id]/estimate/recalculate", () => {
  beforeEach(async () => {
    const db = await getDb();
    await db.delete(schema.jobs).where(eq(schema.jobs.type, "lead.estimate"));
  });

  const recalc = (leadId: string) => call<{ lead: { status: string; estimating: boolean } }>(recalcRoute, { method: "POST", path: `/api/app/leads/${leadId}/estimate/recalculate`, params: { id: leadId }, cookie: acme.cookie });
  const poll = (leadId: string) => call<{ lead: { status: string; estimating: boolean; estimateVersion: number | null } }>(pollRoute, { method: "GET", path: `/api/app/leads/${leadId}`, params: { id: leadId }, cookie: acme.cookie });

  it("queues one estimate job and reports progress until the job has run", async () => {
    const { lead } = await seedLead(acme.business, { status: "needs_review", serviceId: null, serviceName: "Basement finishing" }, { totalLowCents: 0, totalHighCents: 0 });
    const first = await recalc(lead.id);
    expect(first.status).toBe(200);
    expect(first.data.lead).toMatchObject({ status: "estimating", estimating: true });
    await recalc(lead.id);

    const db = await getDb();
    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.type, "lead.estimate"));
    expect(jobs.map((j) => [j.payload, j.dedupeKey, j.status])).toEqual([[{ leadId: lead.id }, `estimate:${lead.id}`, "queued"]]);
    expect((await poll(lead.id)).data.lead.estimating).toBe(true);

    await estimateLeadJob(lead.id);
    const after = await poll(lead.id);
    // No matching service: the new estimate waits for the contractor again.
    expect(after.data.lead).toEqual({ status: "needs_review", estimating: false, estimateVersion: 2 });
  });

  it("refuses booked and closed requests", async () => {
    for (const status of ["booked", "won", "lost", "spam"] as const) {
      const { lead } = await seedLead(acme.business, { status }, {});
      const res = await recalc(lead.id);
      expect(res.status, status).toBe(409);
      expect((await leadOf(lead.id)).status).toBe(status);
    }
  });
});
