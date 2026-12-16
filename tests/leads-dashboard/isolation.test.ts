import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { closeDb, getDb, schema } from "@/server/db/client";
import { GET as getLead, PATCH as patchLead } from "@/app/api/app/leads/[id]/route";
import { POST as saveEstimate } from "@/app/api/app/leads/[id]/estimate/route";
import { POST as sendEstimate } from "@/app/api/app/leads/[id]/estimate/send/route";
import { POST as recalculate } from "@/app/api/app/leads/[id]/estimate/recalculate/route";
import { POST as stopFollowUps } from "@/app/api/app/leads/[id]/follow-ups/stop/route";
import { GET as emailPreview } from "@/app/api/app/leads/[id]/emails/[emailId]/route";
import { ORIGIN, call, createTenant, dateIn, seedLead, type Tenant } from "./helpers";

vi.mock("@/server/jobs/worker", async (original) => ({ ...(await original<typeof import("@/server/jobs/worker")>()), workerRunning: () => true }));

let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  acme = await createTenant("Acme Roofing");
  rival = await createTenant("Rival Roofing");
});

afterAll(closeDb);

const editorBody = {
  lineItems: [{ name: "Repair", description: "", quantity: 1, unitLabel: "per job", unitLowDollars: 100, unitHighDollars: 200 }],
  summary: "",
  included: [],
  canChange: [],
  assumptions: [],
  timeline: "",
  validUntil: dateIn(10),
};

type Params = { id: string; emailId?: string };
type AnyHandler = Parameters<typeof call<unknown, Params>>[0];

/** Every leads route, called on `leadId` with the given session. */
function everyRoute(leadId: string, emailId: string): { name: string; handler: AnyHandler; method: "GET" | "POST" | "PATCH"; path: string; params: Params; body?: unknown }[] {
  const base = `/api/app/leads/${leadId}`;
  return [
    { name: "GET [id]", handler: getLead as AnyHandler, method: "GET", path: base, params: { id: leadId } },
    { name: "PATCH notes", handler: patchLead as AnyHandler, method: "PATCH", path: base, params: { id: leadId }, body: { notes: "hijacked" } },
    { name: "PATCH won", handler: patchLead as AnyHandler, method: "PATCH", path: base, params: { id: leadId }, body: { outcome: { kind: "won", valueDollars: 1 } } },
    { name: "PATCH spam", handler: patchLead as AnyHandler, method: "PATCH", path: base, params: { id: leadId }, body: { outcome: { kind: "spam" } } },
    { name: "POST estimate", handler: saveEstimate as AnyHandler, method: "POST", path: `${base}/estimate`, params: { id: leadId }, body: editorBody },
    { name: "POST send", handler: sendEstimate as AnyHandler, method: "POST", path: `${base}/estimate/send`, params: { id: leadId } },
    { name: "POST recalculate", handler: recalculate as AnyHandler, method: "POST", path: `${base}/estimate/recalculate`, params: { id: leadId } },
    { name: "POST stop", handler: stopFollowUps as AnyHandler, method: "POST", path: `${base}/follow-ups/stop`, params: { id: leadId } },
    { name: "GET email", handler: emailPreview as AnyHandler, method: "GET", path: `${base}/emails/${emailId}`, params: { id: leadId, emailId } },
  ];
}

describe("tenant isolation", () => {
  it("answers 404 to another business on every route and changes nothing", async () => {
    const { lead, estimate } = await seedLead(acme.business, { status: "needs_review", notes: "original" }, {});
    const db = await getDb();
    const emailId = newId("eml");
    await db.insert(schema.emails).values({ id: emailId, businessId: acme.business.id, leadId: lead.id, kind: "estimate_ready", toEmail: lead.email, fromEmail: "a@example.com", subject: "s", html: "<p>secret</p>", text: "secret" });

    for (const route of everyRoute(lead.id, emailId)) {
      const res = await call(route.handler, { method: route.method, path: route.path, params: route.params, cookie: rival.cookie, body: route.body });
      expect(res.status, route.name).toBe(404);
      expect(JSON.stringify(res.data), route.name).not.toContain("secret");
    }

    const [after] = await db.select().from(schema.leads).where(eq(schema.leads.id, lead.id));
    expect(after).toMatchObject({ status: "needs_review", notes: "original", firstActionAt: null, followUpStoppedAt: null });
    const estimates = await db.select().from(schema.estimates).where(eq(schema.estimates.leadId, lead.id));
    expect(estimates.map((e) => [e.id, e.status])).toEqual([[estimate!.id, "pending_review"]]);
    const emails = await db.select().from(schema.emails).where(eq(schema.emails.leadId, lead.id));
    expect(emails).toHaveLength(1);
    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.type, "lead.estimate"));
    expect(jobs).toHaveLength(0);
  });

  it("asks for sign-in without a session", async () => {
    const { lead } = await seedLead(acme.business);
    for (const route of everyRoute(lead.id, newId("eml"))) {
      const res = await call(route.handler, { method: route.method, path: route.path, params: route.params, body: route.body });
      expect(res.status, route.name).toBe(401);
    }
  });

  it("refuses writes from another site", async () => {
    const { lead } = await seedLead(acme.business);
    for (const route of everyRoute(lead.id, newId("eml")).filter((r) => r.method !== "GET")) {
      const res = await route.handler(
        new (await import("next/server")).NextRequest(ORIGIN + route.path, {
          method: route.method,
          headers: { origin: "https://evil.example", cookie: acme.cookie, "content-type": "application/json" },
          body: route.body === undefined ? undefined : JSON.stringify(route.body),
        }),
        { params: Promise.resolve(route.params) },
      );
      expect(res.status, route.name).toBe(403);
    }
  });

  it("answers 404 for ids that cannot exist", async () => {
    for (const id of ["led_missing0000000000000", "../etc", "x"]) {
      const res = await call(getLead as AnyHandler, { method: "GET", path: `/api/app/leads/${encodeURIComponent(id)}`, params: { id }, cookie: acme.cookie });
      expect(res.status, id).toBe(404);
    }
  });
});
