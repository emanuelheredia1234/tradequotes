import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId, newToken } from "@/lib/ids";
import { closeDb, getDb, schema } from "@/server/db/client";
import { enqueue } from "@/server/jobs/queue";
import { leadDetail, stampFirstAction } from "@/server/leads/dashboard";
import { GET as getLead, PATCH as patchLead } from "@/app/api/app/leads/[id]/route";
import { POST as stopRoute } from "@/app/api/app/leads/[id]/follow-ups/stop/route";
import { GET as emailRoute } from "@/app/api/app/leads/[id]/emails/[emailId]/route";
import { call, createTenant, seedLead, type Tenant } from "./helpers";

vi.mock("@/server/jobs/worker", async (original) => ({ ...(await original<typeof import("@/server/jobs/worker")>()), workerRunning: () => true }));

let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  acme = await createTenant("Acme Roofing");
  rival = await createTenant("Rival Roofing");
});

afterAll(closeDb);

async function leadOf(id: string) {
  const db = await getDb();
  const [lead] = await db.select().from(schema.leads).where(eq(schema.leads.id, id));
  return lead;
}

async function eventsOf(leadId: string, type: string) {
  const db = await getDb();
  return db.select().from(schema.events).where(and(eq(schema.events.leadId, leadId), eq(schema.events.type, type as "job_won")));
}

async function queuedFollowUps(leadId: string) {
  const db = await getDb();
  const jobs = await db.select().from(schema.jobs).where(and(eq(schema.jobs.type, "lead.follow_up"), eq(schema.jobs.status, "queued")));
  return jobs.filter((j) => j.payload.leadId === leadId);
}

async function withFollowUps(leadId: string, businessId: string) {
  for (const step of [1, 2]) {
    await enqueue("lead.follow_up", { leadId, step }, { runAt: new Date(Date.now() + step * 3_600_000), dedupeKey: `followup:${leadId}:${step}`, businessId });
  }
}

const patch = (leadId: string, body: unknown, cookie = acme.cookie) => call<{ status: string }>(patchLead, { method: "PATCH", path: `/api/app/leads/${leadId}`, params: { id: leadId }, cookie, body });

describe("first open", () => {
  it("stamps the first action once and records it once", async () => {
    const { lead } = await seedLead(acme.business, { status: "needs_review" }, null, 30);
    expect(await stampFirstAction(lead)).toBe(true);
    const stamped = (await leadOf(lead.id)).firstActionAt;
    expect(stamped).not.toBeNull();

    expect(await stampFirstAction(lead)).toBe(false);
    expect((await leadOf(lead.id)).firstActionAt).toEqual(stamped);
    const events = await eventsOf(lead.id, "contractor_first_action");
    expect(events).toHaveLength(1);
    expect(events[0].meta.secondsSinceRequest).toBeGreaterThanOrEqual(1799);
  });

  it("does not stamp another business's request", async () => {
    const { lead } = await seedLead(acme.business);
    expect(await stampFirstAction({ ...lead, businessId: rival.business.id })).toBe(false);
    expect((await leadOf(lead.id)).firstActionAt).toBeNull();
  });
});

describe("leadDetail", () => {
  it("returns null for another business's request and for malformed ids", async () => {
    const { lead } = await seedLead(acme.business);
    expect(await leadDetail(rival.business, lead.id)).toBeNull();
    expect(await leadDetail(acme.business, "not-an-id")).toBeNull();
    expect((await leadDetail(acme.business, lead.id))?.name).toBe(lead.name);
  });

  it("lists events, emails and estimate versions, newest first, with the next follow-up", async () => {
    const { lead } = await seedLead(acme.business, { status: "estimate_sent", source: { platform: "instagram" } }, { status: "sent", sentAt: new Date() }, 120);
    const db = await getDb();
    await db.insert(schema.events).values({ businessId: acme.business.id, type: "lead_created", leadId: lead.id, createdAt: new Date(Date.now() - 119 * 60_000) });
    await db.insert(schema.emails).values({
      id: newId("eml"),
      businessId: acme.business.id,
      leadId: lead.id,
      kind: "estimate_ready",
      toEmail: lead.email,
      fromEmail: "Acme <hello@example.com>",
      subject: "Your roof repair estimate",
      html: "<p>Hi</p>",
      text: "Hi",
      status: "sent",
      provider: "log",
    });
    await withFollowUps(lead.id, acme.business.id);

    const detail = (await leadDetail(acme.business, lead.id))!;
    expect(detail.sourceLabel).toBe("Instagram");
    expect(detail.activity.map((a) => a.title)).toEqual(["Estimate emailed to the customer", "Request received", "Estimate prepared from your price book"]);
    expect(detail.activity[0].email).toMatchObject({ subject: "Your roof repair estimate", statusLabel: "Saved, not sent" });
    expect(detail.followUps).toMatchObject({ queued: 2, stoppedReason: null, next: { stepLabel: "Follow-up 1" } });
    expect(detail.estimate).toMatchObject({ version: 1, status: "sent", lowCents: 50_000, highCents: 90_000 });
  });
});

describe("PATCH /api/app/leads/[id]", () => {
  it("saves private notes", async () => {
    const { lead } = await seedLead(acme.business);
    const res = await patch(lead.id, { notes: "Gate code 4411. Dog in the yard." });
    expect(res.status).toBe(200);
    expect((await leadOf(lead.id)).notes).toBe("Gate code 4411. Dog in the yard.");
    expect((await patch(lead.id, { notes: "x".repeat(5001) })).status).toBe(400);
    expect((await patch(lead.id, {})).status).toBe(400);
  });

  it("marks a request won with a positive value, ends follow-ups and records the event", async () => {
    const { lead } = await seedLead(acme.business, { status: "viewed" }, { status: "sent", sentAt: new Date() });
    await withFollowUps(lead.id, acme.business.id);

    const zero = await patch(lead.id, { outcome: { kind: "won", valueDollars: 0 } });
    expect(zero.status).toBe(400);
    expect(zero.error?.fields).toHaveProperty(["outcome.valueDollars"]);

    const res = await patch(lead.id, { outcome: { kind: "won", valueDollars: 12_480.5 } });
    expect(res.data).toEqual({ status: "won" });
    const won = await leadOf(lead.id);
    expect(won).toMatchObject({ status: "won", wonValueCents: 1_248_050, followUpStopReason: "won" });
    expect(won.followUpStoppedAt).not.toBeNull();
    expect(won.firstActionAt).not.toBeNull();
    expect(await queuedFollowUps(lead.id)).toHaveLength(0);
    const [event] = await eventsOf(lead.id, "job_won");
    expect(event.meta).toEqual({ valueCents: 1_248_050 });

    // Correcting the value of a won job is allowed; switching straight to another outcome is not.
    expect((await patch(lead.id, { outcome: { kind: "won", valueDollars: 13_000 } })).status).toBe(200);
    expect((await leadOf(lead.id)).wonValueCents).toBe(1_300_000);
    expect((await patch(lead.id, { outcome: { kind: "lost", reason: "Price was too high" } })).status).toBe(409);
  });

  it("marks a request lost with a reason and an optional note", async () => {
    const { lead } = await seedLead(acme.business, { status: "estimate_sent" }, { status: "sent", sentAt: new Date() });
    await withFollowUps(lead.id, acme.business.id);
    expect((await patch(lead.id, { outcome: { kind: "lost", reason: "Because" } })).status).toBe(400);
    const res = await patch(lead.id, { outcome: { kind: "lost", reason: "Went with another contractor", note: "Cheaper by about 10%" } });
    expect(res.data.status).toBe("lost");
    expect(await leadOf(lead.id)).toMatchObject({ status: "lost", lostReason: "Went with another contractor: Cheaper by about 10%", followUpStopReason: "lost" });
    expect(await queuedFollowUps(lead.id)).toHaveLength(0);
    expect((await eventsOf(lead.id, "job_lost"))[0].meta).toEqual({ reason: "Went with another contractor" });
  });

  it("marks a request as not real and stops its follow-ups", async () => {
    const { lead } = await seedLead(acme.business, { status: "estimate_sent" }, { status: "sent", sentAt: new Date() });
    await withFollowUps(lead.id, acme.business.id);
    expect((await patch(lead.id, { outcome: { kind: "spam" } })).data.status).toBe("spam");
    expect(await leadOf(lead.id)).toMatchObject({ status: "spam", followUpStopReason: "spam" });
    expect(await queuedFollowUps(lead.id)).toHaveLength(0);
  });

  it("reopens to the status the request's history supports", async () => {
    const viewed = await seedLead(acme.business, { status: "won", wonValueCents: 100 }, { status: "sent", sentAt: new Date(), firstViewedAt: new Date() });
    expect((await patch(viewed.lead.id, { outcome: { kind: "reopen" } })).data.status).toBe("viewed");
    expect(await leadOf(viewed.lead.id)).toMatchObject({ wonValueCents: null, lostReason: null });

    const sent = await seedLead(acme.business, { status: "lost", lostReason: "Other" }, { status: "sent", sentAt: new Date() });
    expect((await patch(sent.lead.id, { outcome: { kind: "reopen" } })).data.status).toBe("estimate_sent");

    const pending = await seedLead(acme.business, { status: "spam" }, {});
    expect((await patch(pending.lead.id, { outcome: { kind: "reopen" } })).data.status).toBe("needs_review");

    const none = await seedLead(acme.business, { status: "spam" });
    expect((await patch(none.lead.id, { outcome: { kind: "reopen" } })).data.status).toBe("needs_review");

    const booked = await seedLead(acme.business, { status: "lost" }, { status: "sent", sentAt: new Date() });
    const db = await getDb();
    await db.insert(schema.bookings).values({
      id: newId("bkg"),
      businessId: acme.business.id,
      leadId: booked.lead.id,
      startsAt: new Date(Date.now() + 86_400_000),
      endsAt: new Date(Date.now() + 86_400_000 + 7_200_000),
      timezone: "America/New_York",
      manageToken: newToken(24),
    });
    expect((await patch(booked.lead.id, { outcome: { kind: "reopen" } })).data.status).toBe("booked");

    expect((await patch(booked.lead.id, { outcome: { kind: "reopen" } })).status).toBe(409);
  });
});

describe("POST /api/app/leads/[id]/follow-ups/stop", () => {
  it("stops the sequence and removes the queued emails", async () => {
    const { lead } = await seedLead(acme.business, { status: "estimate_sent" }, { status: "sent", sentAt: new Date() });
    await withFollowUps(lead.id, acme.business.id);
    const other = await seedLead(acme.business, { status: "estimate_sent" }, { status: "sent", sentAt: new Date() });
    await withFollowUps(other.lead.id, acme.business.id);

    const res = await call<{ followUps: { next: null; stoppedReason: string } }>(stopRoute, { method: "POST", path: `/api/app/leads/${lead.id}/follow-ups/stop`, params: { id: lead.id }, cookie: acme.cookie });
    expect(res.status).toBe(200);
    expect(res.data.followUps).toEqual({ next: null, queued: 0, stoppedReason: "You stopped them." });
    expect((await leadOf(lead.id)).followUpStopReason).toBe("stopped");
    expect(await queuedFollowUps(lead.id)).toHaveLength(0);
    expect(await queuedFollowUps(other.lead.id)).toHaveLength(2);
  });
});

describe("GET /api/app/leads/[id]/emails/[emailId]", () => {
  it("returns the stored email to the owner only, and only through its own request", async () => {
    const { lead } = await seedLead(acme.business);
    const sibling = await seedLead(acme.business);
    const db = await getDb();
    const id = newId("eml");
    await db.insert(schema.emails).values({ id, businessId: acme.business.id, leadId: lead.id, kind: "follow_up", toEmail: lead.email, fromEmail: "a@example.com", subject: "Any questions?", html: "<p>Hello <b>there</b></p>", text: "Hello there" });

    const ok = await call<{ email: { html: string; subject: string; to: string } }, { id: string; emailId: string }>(emailRoute, { method: "GET", path: `/api/app/leads/${lead.id}/emails/${id}`, params: { id: lead.id, emailId: id }, cookie: acme.cookie });
    expect(ok.status).toBe(200);
    expect(ok.data.email).toEqual({ id, subject: "Any questions?", to: lead.email, html: "<p>Hello <b>there</b></p>" });
    expect(ok.headers.get("cache-control")).toBe("private, no-store");

    const viaSibling = await call(emailRoute, { method: "GET", path: `/api/app/leads/${sibling.lead.id}/emails/${id}`, params: { id: sibling.lead.id, emailId: id }, cookie: acme.cookie });
    expect(viaSibling.status).toBe(404);
    const stranger = await call(emailRoute, { method: "GET", path: `/api/app/leads/${lead.id}/emails/${id}`, params: { id: lead.id, emailId: id }, cookie: rival.cookie });
    expect(stranger.status).toBe(404);
    const anonymous = await call(emailRoute, { method: "GET", path: `/api/app/leads/${lead.id}/emails/${id}`, params: { id: lead.id, emailId: id } });
    expect(anonymous.status).toBe(401);
  });
});

describe("GET /api/app/leads/[id]", () => {
  it("reports whether an estimate is being prepared", async () => {
    const { lead } = await seedLead(acme.business, { status: "estimating" });
    const res = await call<{ lead: unknown }>(getLead, { method: "GET", path: `/api/app/leads/${lead.id}`, params: { id: lead.id }, cookie: acme.cookie });
    expect(res.data.lead).toEqual({ status: "estimating", estimating: true, estimateVersion: null });
  });
});
