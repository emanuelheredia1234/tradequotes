import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { BookingDto, EstimateView, LeadSubmission, LeadSubmissionResult, SlotsResponse } from "@/lib/api";
import { activeServices, updateBusiness } from "@/server/businesses/service";
import { openSlots } from "@/server/booking/service";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Business, Lead, Service } from "@/server/db/schema";
import { drainJobs } from "@/server/jobs/queue";
import { latestEstimate } from "@/server/leads/estimate-job";
import { resetRateLimits } from "@/server/security/rate-limit";
import { POST as submitLead } from "@/app/api/public/leads/route";
import { GET as leadState } from "@/app/api/public/leads/[token]/route";
import { POST as chooseTier } from "@/app/api/public/leads/[token]/tier/route";
import { GET as leadSlots } from "@/app/api/public/leads/[token]/slots/route";
import { POST as bookVisit } from "@/app/api/public/leads/[token]/booking/route";
import { POST as addPhoto } from "@/app/api/public/leads/[token]/photos/route";
import { GET as bookingSlots } from "@/app/api/public/bookings/[token]/route";
import { POST as cancelVisit } from "@/app/api/public/bookings/[token]/cancel/route";
import { POST as rescheduleVisit } from "@/app/api/public/bookings/[token]/reschedule/route";
import { ORIGIN, createTenant, errorOf, get, params, photo, upload, useLocalStorage, type Tenant } from "../media/helpers";

/**
 * The homeowner's routes behind the quote form, the estimate page and the
 * manage-appointment page, called the way the browser calls them. They are
 * opened by capability tokens, never by a session, so every cross-business
 * test checks that a contractor's sign-in adds nothing.
 */

let cleanup: () => Promise<void>;
let acme: Tenant;
let rival: Tenant;
let seq = 0;

beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
  acme = await createTenant("Acme Remodeling");
  rival = await createTenant("Rival Builders");
  // A mailing address lets estimates go straight to the customer instead of waiting for review.
  for (const tenant of [acme, rival]) {
    tenant.business = await updateBusiness(tenant.business.id, { addressLine: "100 Main St", city: "Austin", region: "TX", postalCode: "78701", phone: "(512) 555-0100" });
  }
});

beforeEach(() => resetRateLimits());

afterAll(async () => {
  await closeDb();
  await cleanup();
});

function post(pathname: string, body: unknown, headers: Record<string, string> = {}): NextRequest {
  seq += 1;
  return new NextRequest(ORIGIN + pathname, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `203.0.113.${seq % 250}`, ...headers },
    body: JSON.stringify(body),
  });
}

/** A service with a select question, so the estimate offers good / better / best options. */
async function tieredService(business: Business): Promise<Service> {
  const services = await activeServices(business.id);
  const service = services.find((s) => s.questions.some((q) => q.type === "select")) ?? services[0];
  if (!service) throw new Error("the general trade pack has no services");
  return service;
}

function answersFor(service: Service): LeadSubmission["answers"] {
  const answers: LeadSubmission["answers"] = {};
  for (const q of service.questions) {
    if (q.type === "select") answers[q.key] = q.options[0].value;
    else if (q.type === "number" && q.required) answers[q.key] = q.min ?? 1;
    else if (q.type === "text" && q.required) answers[q.key] = "Standard";
  }
  return answers;
}

async function submission(business: Business, overrides: Partial<LeadSubmission> = {}): Promise<LeadSubmission> {
  const service = await tieredService(business);
  seq += 1;
  return {
    slug: business.slug,
    serviceKey: service.key,
    answers: answersFor(service),
    description: "",
    timing: "two_weeks",
    postalCode: "78701",
    name: "Casey Customer",
    email: `casey${seq}@example.com`,
    phone: "(512) 555-0199",
    photoIds: [],
    consentText: "",
    elapsedMs: 30_000,
    ...overrides,
  };
}

async function leadFor(res: Response): Promise<Lead> {
  expect(res.status).toBe(200);
  const { estimatePath } = (await res.json()) as LeadSubmissionResult;
  const token = estimatePath.split("/e/")[1];
  const db = await getDb();
  const [lead] = await db.select().from(schema.leads).where(eq(schema.leads.publicToken, token));
  return lead;
}

/** A submitted request whose estimate has been worked out. */
async function pricedLead(tenant: Tenant): Promise<Lead> {
  const lead = await leadFor(await submitLead(post("/api/public/leads", await submission(tenant.business)), noParams));
  await drainJobs({ types: ["lead.estimate"], maxMs: 60_000 });
  return lead;
}

const tokenParams = (token: string) => params({ token });
const noParams = params({});

describe("POST /api/public/leads", () => {
  it("stores the request for the business on the form and answers with its estimate page", async () => {
    const lead = await leadFor(await submitLead(post("/api/public/leads", await submission(acme.business)), noParams));
    expect(lead.businessId).toBe(acme.business.id);
    expect(lead.status).toBe("estimating");
  });

  it("names the fields that need fixing", async () => {
    const res = await submitLead(post("/api/public/leads", await submission(acme.business, { postalCode: "12", email: "not-an-email", name: "A" })), noParams);
    expect(res.status).toBe(400);
    const error = await errorOf(res);
    expect(Object.keys(error.fields ?? {})).toEqual(expect.arrayContaining(["postalCode", "email", "name"]));
  });

  it("refuses an unknown quote page", async () => {
    const res = await submitLead(post("/api/public/leads", await submission(acme.business, { slug: "no-such-business" })), noParams);
    expect(res.status).toBe(404);
  });

  it("files a request under the business of the slug, whoever is signed in, and refuses another business's service", async () => {
    const acmeService = await tieredService(acme.business);
    const lead = await leadFor(await submitLead(post("/api/public/leads", await submission(rival.business), { cookie: acme.cookie }), noParams));
    expect(lead.businessId).toBe(rival.business.id);

    const rivalServices = await activeServices(rival.business.id);
    const db = await getDb();
    // Make Acme's service key unique to Acme, so it cannot match one of Rival's.
    await db.update(schema.services).set({ key: "acme-only-service" }).where(eq(schema.services.id, acmeService.id));
    expect(rivalServices.some((s) => s.key === "acme-only-service")).toBe(false);
    const res = await submitLead(post("/api/public/leads", await submission(rival.business, { serviceKey: "acme-only-service" }), { cookie: acme.cookie }), noParams);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields?.serviceKey).toBeTruthy();
    await db.update(schema.services).set({ key: acmeService.key }).where(eq(schema.services.id, acmeService.id));
  });
});

describe("GET /api/public/leads/[token]", () => {
  it("returns the estimate state without counting a view", async () => {
    const lead = await pricedLead(acme);
    const res = await leadState(get(`/api/public/leads/${lead.publicToken}`), tokenParams(lead.publicToken));
    expect(res.status).toBe(200);
    const view = (await res.json()) as EstimateView;
    expect(view.status).toBe("ready");
    expect(view.business.name).toBe("Acme Remodeling");
    expect((await latestEstimate(lead.id))?.viewCount).toBe(0);
  });

  it("does not open for a made-up token, even for a signed-in contractor", async () => {
    const res = await leadState(get("/api/public/leads/notARealTokenAtAll1234", { cookie: acme.cookie }), tokenParams("notARealTokenAtAll1234"));
    expect(res.status).toBe(404);
  });
});

describe("POST /api/public/leads/[token]/tier", () => {
  it("remembers the option the customer chose", async () => {
    const lead = await pricedLead(acme);
    const estimate = await latestEstimate(lead.id);
    const tier = estimate?.tiers.at(-1);
    expect(tier).toBeTruthy();
    const res = await chooseTier(post(`/api/public/leads/${lead.publicToken}/tier`, { tierKey: tier?.key }), tokenParams(lead.publicToken));
    expect(res.status).toBe(200);
    const db = await getDb();
    const [stored] = await db.select().from(schema.leads).where(eq(schema.leads.id, lead.id));
    expect(stored.tierKey).toBe(tier?.key);
  });

  it("only accepts options of this request's own estimate, and only changes this request", async () => {
    const mine = await pricedLead(acme);
    const theirs = await pricedLead(rival);
    const res = await chooseTier(post(`/api/public/leads/${mine.publicToken}/tier`, { tierKey: "made-up-option" }, { cookie: rival.cookie }), tokenParams(mine.publicToken));
    expect(res.status).toBe(400);
    const db = await getDb();
    const [untouched] = await db.select().from(schema.leads).where(eq(schema.leads.id, theirs.id));
    expect(untouched.tierKey).toBeNull();
  });
});

describe("booking routes", () => {
  it("lists open times, books one, and answers 409 when the same window is booked again", async () => {
    const first = await pricedLead(acme);
    const second = await pricedLead(acme);
    const slotsRes = await leadSlots(get(`/api/public/leads/${first.publicToken}/slots`), tokenParams(first.publicToken));
    expect(slotsRes.status).toBe(200);
    const { days } = (await slotsRes.json()) as SlotsResponse;
    const start = days[0]?.slots[0]?.start;
    expect(start).toBeTruthy();

    const visit = { start, address: "12 Elm St, Austin, TX", phone: "(512) 555-0199" };
    const booked = await bookVisit(post(`/api/public/leads/${first.publicToken}/booking`, visit), tokenParams(first.publicToken));
    expect(booked.status).toBe(200);
    expect(((await booked.json()) as { booking: BookingDto }).booking.status).toBe("confirmed");

    const clash = await bookVisit(post(`/api/public/leads/${second.publicToken}/booking`, visit), tokenParams(second.publicToken));
    expect(clash.status).toBe(409);
    const again = await bookVisit(post(`/api/public/leads/${first.publicToken}/booking`, { ...visit, start: days[0].slots[1]?.start ?? start }), tokenParams(first.publicToken));
    expect(again.status).toBe(409);
  });

  it("moves and cancels from the manage link; a second cancel changes nothing and a canceled visit cannot move", async () => {
    const lead = await pricedLead(acme);
    const slots = await openSlots(acme.business);
    const res = await bookVisit(
      post(`/api/public/leads/${lead.publicToken}/booking`, { start: slots[0].start.toISOString(), address: "12 Elm St, Austin, TX", phone: "(512) 555-0199" }),
      tokenParams(lead.publicToken),
    );
    const { booking } = (await res.json()) as { booking: BookingDto };
    const token = booking.managePath.split("/b/")[1];

    const open = await bookingSlots(get(`/api/public/bookings/${token}`), tokenParams(token));
    const { days } = (await open.json()) as SlotsResponse;
    // The appointment's own window is free for it, so it is listed.
    expect(days.flatMap((d) => d.slots).some((s) => s.start === booking.start)).toBe(true);

    const target = days.flatMap((d) => d.slots).find((s) => s.start !== booking.start);
    const moved = await rescheduleVisit(post(`/api/public/bookings/${token}/reschedule`, { start: target?.start }), tokenParams(token));
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as { booking: BookingDto }).booking.start).toBe(target?.start);

    const canceled = await cancelVisit(post(`/api/public/bookings/${token}/cancel`, { reason: "Found someone else" }), tokenParams(token));
    expect(((await canceled.json()) as { booking: BookingDto }).booking.status).toBe("canceled");
    const twice = await cancelVisit(post(`/api/public/bookings/${token}/cancel`, {}), tokenParams(token));
    expect(twice.status).toBe(200);
    expect(((await twice.json()) as { booking: BookingDto }).booking.status).toBe("canceled");

    const late = await rescheduleVisit(post(`/api/public/bookings/${token}/reschedule`, { start: target?.start }), tokenParams(token));
    expect(late.status).toBe(410);
  });

  it("does not let a contractor's sign-in open or change another business's appointment without its link", async () => {
    const res = await cancelVisit(post("/api/public/bookings/notARealManageToken123/cancel", {}, { cookie: rival.cookie }), tokenParams("notARealManageToken123"));
    expect(res.status).toBe(404);
    const slots = await bookingSlots(get("/api/public/bookings/notARealManageToken123", { cookie: rival.cookie }), tokenParams("notARealManageToken123"));
    expect(slots.status).toBe(404);
  });
});

describe("POST /api/public/leads/[token]/photos", () => {
  it("adds a private photo to the request and returns only an inline preview", async () => {
    const lead = await pricedLead(acme);
    const res = await addPhoto(upload(`/api/public/leads/${lead.publicToken}/photos`, {}, { data: await photo() }, { origin: ORIGIN }), tokenParams(lead.publicToken));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; thumbUrl: string };
    expect(body.thumbUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
    const db = await getDb();
    const [asset] = await db.select().from(schema.assets).where(eq(schema.assets.id, body.id));
    expect(asset).toMatchObject({ businessId: acme.business.id, leadId: lead.id, visibility: "private", kind: "lead_photo" });
  });

  it("refuses an upload for an unknown request", async () => {
    const res = await addPhoto(upload("/api/public/leads/notARealTokenAtAll1234/photos", {}, { data: await photo() }, { origin: ORIGIN, cookie: acme.cookie }), tokenParams("notARealTokenAtAll1234"));
    expect(res.status).toBe(404);
  });
});
