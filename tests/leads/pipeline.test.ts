import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import type { LeadSubmission } from "@/lib/api";
import { newId } from "@/lib/ids";
import type { BusinessSettings } from "@/lib/types";
import { bookSlot, cancelBooking, openSlots, rescheduleBooking } from "@/server/booking/service";
import { activeServices, createBusiness, customerEmailBlocker, getBusiness, updateBusiness } from "@/server/businesses/service";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Business, Lead, Service } from "@/server/db/schema";
import { suppress, suppressionFor } from "@/server/email/unsubscribe";
import { HttpError } from "@/server/http/errors";
import { drainJobs } from "@/server/jobs/queue";
import { latestEstimate } from "@/server/leads/estimate-job";
import { followUpJob } from "@/server/leads/follow-up";
import { createLead } from "@/server/leads/intake";
import { resetRateLimits } from "@/server/security/rate-limit";

/**
 * The customer-facing pipeline end to end against the embedded database:
 * request, estimate, emails, follow-ups and booking. Estimates come from the
 * price-book rules (no AI key in tests) and emails go to the stored outbox.
 */

let seq = 0;
const next = () => ++seq;

async function makeBusiness(opts: { address?: boolean; settings?: (s: BusinessSettings) => void } = {}): Promise<Business> {
  const db = await getDb();
  const n = next();
  const [user] = await db
    .insert(schema.users)
    .values({ id: newId("usr"), email: `owner${n}@example.com`, passwordHash: "x", name: `Owner ${n}` })
    .returning();
  const business = await createBusiness(user, { name: `Pipeline Test Co ${n}`, tradeId: "general", timezone: "America/Chicago" });
  const settings = structuredClone(business.settings);
  // Follow-ups may go out at any hour in tests, so results never depend on the clock.
  settings.followUps.quietStart = 0;
  settings.followUps.quietEnd = 24;
  opts.settings?.(settings);
  const address = opts.address === false ? {} : { addressLine: "100 Main St", city: "Austin", region: "TX", postalCode: "78701" };
  return updateBusiness(business.id, { ...address, phone: "(512) 555-0100", settings });
}

/** Answers every required question with its first option, like a customer taking the defaults. */
function answersFor(service: Service): Record<string, string | number | boolean> {
  const answers: Record<string, string | number | boolean> = {};
  for (const q of service.questions) {
    if (q.type === "select") answers[q.key] = q.options[0].value;
    else if (q.type === "number" && q.required) answers[q.key] = q.min ?? 1;
    else if (q.type === "text" && q.required) answers[q.key] = "Standard";
  }
  return answers;
}

async function submit(business: Business, overrides: Partial<LeadSubmission> = {}): Promise<Lead> {
  const services = await activeServices(business.id);
  const service = services.find((s) => s.key === "service-call") ?? services[0];
  const n = next();
  const input: LeadSubmission = {
    slug: business.slug,
    serviceKey: service.key,
    answers: answersFor(service),
    description: "Leaky faucet in the kitchen",
    timing: "two_weeks",
    postalCode: "78701",
    name: `Casey Customer ${n}`,
    email: `customer${n}@example.com`,
    phone: "(512) 555-0199",
    photoIds: [],
    consentText: "",
    elapsedMs: 30_000,
    ...overrides,
  };
  const { lead } = await createLead(business, input, { ip: `198.51.100.${n % 250}`, userAgent: "vitest" });
  if (!lead) throw new Error("submission was dropped");
  return lead;
}

async function reload(lead: Lead): Promise<Lead> {
  const db = await getDb();
  const [row] = await db.select().from(schema.leads).where(eq(schema.leads.id, lead.id));
  return row;
}

async function emailsFor(leadId: string) {
  const db = await getDb();
  return db.select().from(schema.emails).where(eq(schema.emails.leadId, leadId)).orderBy(asc(schema.emails.createdAt));
}

async function runEstimates(): Promise<void> {
  await drainJobs({ types: ["lead.estimate", "email.send"], maxMs: 60_000 });
}

beforeEach(async () => {
  resetRateLimits();
  const db = await getDb();
  await db.delete(schema.jobs);
});

afterAll(async () => {
  await closeDb();
});

describe("estimates", () => {
  it("prices a request from the price book, emails it and schedules the follow-ups", async () => {
    const business = await makeBusiness();
    const lead = await submit(business);
    expect(lead.status).toBe("estimating");

    await runEstimates();

    const after = await reload(lead);
    expect(after.status).toBe("estimate_sent");
    const estimate = await latestEstimate(lead.id);
    expect(estimate?.status).toBe("sent");
    expect(estimate?.source).toBe("rules");
    expect(estimate!.totalLowCents).toBeGreaterThan(0);
    expect(estimate!.totalHighCents).toBeGreaterThanOrEqual(estimate!.totalLowCents);

    const emails = await emailsFor(lead.id);
    const toCustomer = emails.filter((e) => e.toEmail === lead.email);
    expect(toCustomer.map((e) => e.kind)).toEqual(["estimate_ready"]);
    expect(toCustomer[0].status).toBe("sent");
    expect(toCustomer[0].headers["List-Unsubscribe"]).toMatch(/^<http/);
    expect(emails.some((e) => e.kind === "contractor_new_lead")).toBe(true);

    const db = await getDb();
    const followUps = await db.select().from(schema.jobs).where(and(eq(schema.jobs.type, "lead.follow_up"), eq(schema.jobs.status, "queued")));
    const mine = followUps.filter((j) => (j.payload as { leadId: string }).leadId === lead.id);
    expect(mine.length).toBeGreaterThanOrEqual(3);
    for (const job of mine) expect(job.runAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("holds every estimate for review while the business has no mailing address, and emails nothing to the customer", async () => {
    const business = await makeBusiness({ address: false });
    expect(customerEmailBlocker(business)).toMatch(/mailing address/);
    const lead = await submit(business);

    await runEstimates();

    expect((await reload(lead)).status).toBe("needs_review");
    const estimate = await latestEstimate(lead.id);
    expect(estimate?.status).toBe("pending_review");
    expect(estimate?.flags.reviewReasons.join(" ")).toMatch(/mailing address/);
    const emails = await emailsFor(lead.id);
    expect(emails.filter((e) => e.toEmail === lead.email)).toEqual([]);
    expect(emails.some((e) => e.kind === "contractor_new_lead")).toBe(true);
  });

  it("in review mode tells the customer the estimate is coming and waits for the contractor", async () => {
    const business = await makeBusiness({ settings: (s) => void (s.estimate.mode = "review") });
    const lead = await submit(business);

    await runEstimates();

    expect((await reload(lead)).status).toBe("needs_review");
    expect((await latestEstimate(lead.id))?.status).toBe("pending_review");
    const kinds = (await emailsFor(lead.id)).filter((e) => e.toEmail === lead.email).map((e) => e.kind);
    expect(kinds).toEqual(["request_received"]);
  });
});

describe("intake", () => {
  it("silently drops submissions that look automated", async () => {
    const business = await makeBusiness();
    const honeypot = await createLead(business, { ...(await baseInput(business)), website: "http://spam.example" }, { ip: "198.51.100.200", userAgent: "bot" });
    const tooFast = await createLead(business, { ...(await baseInput(business)), elapsedMs: 900 }, { ip: "198.51.100.201", userAgent: "bot" });
    expect(honeypot.lead).toBeNull();
    expect(tooFast.lead).toBeNull();
  });

  it("rejects unknown services and a missing phone when the form requires one", async () => {
    const business = await makeBusiness({ settings: (s) => void (s.form.requirePhone = true) });
    const error = await createLead(business, { ...(await baseInput(business)), serviceKey: "no-such-service", phone: undefined }, { ip: "198.51.100.202", userAgent: "vitest" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).fields).toMatchObject({ serviceKey: expect.any(String), phone: expect.any(String) });
  });

  it("a new request lifts the customer's own earlier unsubscribe, but never a bounce", async () => {
    const business = await makeBusiness();
    const email = `returning${next()}@example.com`;
    await suppress(business.id, email, "unsubscribed");
    await submit(business, { email });
    expect(await suppressionFor(business.id, email)).toBeNull();

    const bounced = `bounced${next()}@example.com`;
    await suppress(null, bounced, "bounce");
    await submit(business, { email: bounced });
    expect(await suppressionFor(business.id, bounced)).toBe("bounce");
  });
});

describe("follow-ups", () => {
  it("sends a follow-up while the customer is deciding, and stays quiet once they booked or opted out", async () => {
    const business = await makeBusiness();
    const lead = await submit(business);
    await runEstimates();

    expect(await followUpJob(lead.id, 1)).toEqual({ sent: true });
    await drainJobs({ types: ["email.send"] });
    expect((await emailsFor(lead.id)).some((e) => e.kind === "follow_up" && e.status === "sent")).toBe(true);
    // The same step never goes out twice.
    expect(await followUpJob(lead.id, 1)).toEqual({ sent: false });

    await suppress(business.id, lead.email, "not_now");
    expect(await followUpJob(lead.id, 2)).toMatchObject({ skipped: expect.any(String) });
  });

  it("does not send follow-ups for a business without a mailing address", async () => {
    const business = await makeBusiness();
    const lead = await submit(business);
    await runEstimates();
    await updateBusiness(business.id, { addressLine: null });
    expect(await followUpJob(lead.id, 1)).toEqual({ skipped: "no mailing address" });
  });
});

describe("booking", () => {
  it("books, reschedules and cancels a visit with emails at every step", async () => {
    const business = await makeBusiness();
    const lead = await submit(business);
    await runEstimates();

    const slots = await openSlots(business);
    expect(slots.length).toBeGreaterThan(1);
    const booking = await bookSlot(await reload(lead), { start: slots[0].start.toISOString(), address: "12 Elm St, Austin, TX" });
    expect(booking.status).toBe("confirmed");
    const booked = await reload(lead);
    expect(booked.status).toBe("booked");
    expect(booked.followUpStoppedAt).not.toBeNull();
    // Follow-ups stop once the customer has booked.
    expect(await followUpJob(lead.id, 2)).toMatchObject({ skipped: expect.any(String) });

    const db = await getDb();
    const reminders = await db.select().from(schema.jobs).where(eq(schema.jobs.type, "booking.reminder"));
    expect(reminders.some((j) => (j.payload as { bookingId: string }).bookingId === booking.id)).toBe(true);

    const fresh = (await getBusiness(business.id))!;
    const moved = await rescheduleBooking(booking, booked, fresh, slots[1].start.toISOString());
    expect(moved.startsAt.toISOString()).toBe(slots[1].start.toISOString());

    const canceled = await cancelBooking(moved, booked, fresh, { reason: "Changed plans", by: "customer" });
    expect(canceled.status).toBe("canceled");
    expect((await reload(lead)).status).toBe("viewed");

    await drainJobs({ types: ["email.send"] });
    const kinds = (await emailsFor(lead.id)).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["booking_confirmed", "contractor_booking", "booking_canceled"]));
  });

  it("refuses a window that was just taken", async () => {
    const business = await makeBusiness();
    const first = await submit(business);
    const second = await submit(business);
    await runEstimates();
    const [slot] = await openSlots(business);
    await bookSlot(await reload(first), { start: slot.start.toISOString(), address: "1 First St, Austin, TX" });
    const error = await bookSlot(await reload(second), { start: slot.start.toISOString(), address: "2 Second St, Austin, TX" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(409);
  });
});

async function baseInput(business: Business): Promise<LeadSubmission> {
  const services = await activeServices(business.id);
  const n = next();
  return {
    slug: business.slug,
    serviceKey: services[0].key,
    answers: answersFor(services[0]),
    description: "",
    timing: "flexible",
    postalCode: "78701",
    name: `Visitor ${n}`,
    email: `visitor${n}@example.com`,
    phone: "(512) 555-0142",
    photoIds: [],
    consentText: "",
    elapsedMs: 20_000,
  };
}
