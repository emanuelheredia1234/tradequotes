import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { newId } from "@/lib/ids";
import { closeDb, getDb, schema } from "@/server/db/client";
import { resetRateLimits } from "@/server/security/rate-limit";
import { addPhotos, readyCampaign } from "../ads/helpers";
import { seedBooking } from "../jobs-dashboard/helpers";
import { createTenant as createAddressedTenant, seedLead } from "../leads-dashboard/helpers";
import { ORIGIN, createUser, useLocalStorage, type Tenant } from "../media/helpers";

/**
 * Walks every route file under src/app/api/app (and the admin routes) as a
 * second contractor holding the first one's ids. Every exported method must
 * be listed in the table below: a new route fails this test until someone has
 * decided how it could be abused across tenants.
 *
 * Routes that take an id of a tenant's object must answer exactly as for an
 * unknown id (404). Routes that take no id act on the caller's own business;
 * they are still called, and must not echo anything of the other tenant.
 * Afterwards the first tenant's rows must be byte-for-byte what they were.
 */

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

interface Attempt {
  /** Route directory below src/app/api, e.g. "app/leads/[id]". */
  route: string;
  method: Method;
  /** Request path and query. */
  path: string;
  params?: Record<string, string>;
  body?: unknown;
  /** "foreign": carries the victim's id and must be refused as not found. "own": takes no id. "admin": platform operators only. */
  kind: "foreign" | "own" | "admin";
  /** For a foreign id inside a list or choice, the refusal that route gives instead of 404 (it names nothing of the victim). */
  refusedWith?: number;
}

const MODULES = import.meta.glob<Record<string, unknown>>("/src/app/api/{app,admin}/**/route.ts");
const METHODS: Method[] = ["GET", "POST", "PATCH", "PUT", "DELETE"];

let cleanup: () => Promise<void>;
let victim: Tenant;
let attacker: Tenant;
const ids: Record<string, string> = {};
// Strings only the victim's data contains. None may appear in anything the attacker is shown.
const SECRETS = ["Victoria Private", "victoria.private@example.com", "gate code 4471", "Acme Hidden Roofing"];

afterAll(async () => {
  await cleanup?.();
  await closeDb();
});

beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
  victim = await createAddressedTenant("Acme Hidden Roofing");
  attacker = await createAddressedTenant("Rival Remodeling");
  const db = await getDb();

  const { lead } = await seedLead(victim.business, { name: "Victoria Private", email: "victoria.private@example.com", notes: "gate code 4471", status: "viewed" }, { status: "sent" });
  ids.lead = lead.id;
  const [email] = await db
    .insert(schema.emails)
    .values({ id: newId("eml"), businessId: victim.business.id, leadId: lead.id, kind: "estimate_ready", toEmail: lead.email, fromEmail: "a@example.com", subject: "Your estimate, Victoria Private", html: "<p>gate code 4471</p>", text: "gate code 4471", status: "sent" })
    .returning();
  ids.email = email.id;
  ids.booking = (await seedBooking(victim.business, lead, { start: new Date(Date.now() + 3 * 86_400_000), note: "gate code 4471" })).id;

  await addPhotos(victim.business, 2);
  const [asset] = await db.select().from(schema.assets).where(eq(schema.assets.businessId, victim.business.id)).limit(1);
  ids.asset = asset.id;
  const { campaignId, creatives } = await readyCampaign(victim.business, 1);
  ids.campaign = campaignId;
  ids.creative = creatives[0].id;
  const [post] = await db
    .insert(schema.posts)
    .values({ id: newId("pst"), businessId: victim.business.id, creativeId: ids.creative, status: "scheduled", platforms: ["facebook"], caption: "gate code 4471", scheduledAt: new Date(Date.now() + 86_400_000), simulated: true })
    .returning();
  ids.post = post.id;
  const [service] = await db.select().from(schema.services).where(eq(schema.services.businessId, victim.business.id)).limit(1);
  ids.service = service.id;

  // The attacker's own request, to mix with the victim's email id.
  ids.attackerLead = (await seedLead(attacker.business, { name: "Rival Customer" })).lead.id;
  // A photo of their own, so routes that need one get past their own checks.
  await addPhotos(attacker.business, 1);
});

function attempts(): Attempt[] {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const { lead, email, booking, asset, campaign, creative, post, service, attackerLead } = ids;
  return [
    // ─── ids of the victim's objects
    { route: "app/assets/[id]", method: "PATCH", path: `/api/app/assets/${asset}`, params: { id: asset }, body: { archived: true }, kind: "foreign" },
    { route: "app/assets/[id]", method: "DELETE", path: `/api/app/assets/${asset}`, params: { id: asset }, kind: "foreign" },
    { route: "app/bookings/[id]", method: "PATCH", path: `/api/app/bookings/${booking}`, params: { id: booking }, body: { action: "cancel", reason: "hijacked" }, kind: "foreign" },
    { route: "app/bookings", method: "POST", path: "/api/app/bookings", body: { leadId: lead, time: { type: "custom", date: day(4), time: "09:00", minutes: 60 }, address: "1 Hijack Lane", allowOverlap: true }, kind: "foreign" },
    { route: "app/bookings/slots", method: "GET", path: `/api/app/bookings/slots?exclude=${booking}`, kind: "foreign" },
    { route: "app/campaigns/[id]", method: "GET", path: `/api/app/campaigns/${campaign}`, params: { id: campaign }, kind: "foreign" },
    { route: "app/creatives/[id]", method: "GET", path: `/api/app/creatives/${creative}`, params: { id: creative }, kind: "foreign" },
    { route: "app/creatives/[id]", method: "PATCH", path: `/api/app/creatives/${creative}`, params: { id: creative }, body: { caption: "hijacked" }, kind: "foreign" },
    { route: "app/creatives/[id]", method: "POST", path: `/api/app/creatives/${creative}`, params: { id: creative }, body: { action: "archive" }, kind: "foreign" },
    { route: "app/creatives/[id]/publish-options", method: "GET", path: `/api/app/creatives/${creative}/publish-options`, params: { id: creative }, kind: "foreign" },
    { route: "app/creatives/[id]/variant", method: "POST", path: `/api/app/creatives/${creative}/variant?format=square`, params: { id: creative }, kind: "foreign" },
    { route: "app/leads/[id]", method: "GET", path: `/api/app/leads/${lead}`, params: { id: lead }, kind: "foreign" },
    { route: "app/leads/[id]", method: "PATCH", path: `/api/app/leads/${lead}`, params: { id: lead }, body: { notes: "hijacked", outcome: { kind: "spam" } }, kind: "foreign" },
    { route: "app/leads/[id]/emails/[emailId]", method: "GET", path: `/api/app/leads/${lead}/emails/${email}`, params: { id: lead, emailId: email }, kind: "foreign" },
    // Own request id, foreign email id: the email must still be refused.
    { route: "app/leads/[id]/emails/[emailId]", method: "GET", path: `/api/app/leads/${attackerLead}/emails/${email}`, params: { id: attackerLead, emailId: email }, kind: "foreign" },
    { route: "app/leads/[id]/estimate", method: "POST", path: `/api/app/leads/${lead}/estimate`, params: { id: lead }, body: { lineItems: [{ name: "Hijack", quantity: 1, unitLowDollars: 1, unitHighDollars: 2 }], validUntil: day(30) }, kind: "foreign" },
    { route: "app/leads/[id]/estimate/recalculate", method: "POST", path: `/api/app/leads/${lead}/estimate/recalculate`, params: { id: lead }, kind: "foreign" },
    { route: "app/leads/[id]/estimate/send", method: "POST", path: `/api/app/leads/${lead}/estimate/send`, params: { id: lead }, kind: "foreign" },
    { route: "app/leads/[id]/follow-ups/stop", method: "POST", path: `/api/app/leads/${lead}/follow-ups/stop`, params: { id: lead }, kind: "foreign" },
    { route: "app/posts/[id]/cancel", method: "POST", path: `/api/app/posts/${post}/cancel`, params: { id: post }, kind: "foreign" },
    { route: "app/posts/[id]/retry", method: "POST", path: `/api/app/posts/${post}/retry`, params: { id: post }, kind: "foreign" },
    { route: "app/posts", method: "POST", path: "/api/app/posts", body: { creativeId: creative, platforms: ["facebook"] }, kind: "foreign" },
    { route: "app/services/[id]", method: "GET", path: `/api/app/services/${service}`, params: { id: service }, kind: "foreign" },
    { route: "app/services/[id]", method: "PATCH", path: `/api/app/services/${service}`, params: { id: service }, body: { name: "Hijacked" }, kind: "foreign" },
    { route: "app/services/[id]", method: "DELETE", path: `/api/app/services/${service}`, params: { id: service }, kind: "foreign" },
    { route: "app/services", method: "POST", path: "/api/app/services", body: { source: "copy", id: service }, kind: "foreign" },
    { route: "app/services", method: "PATCH", path: "/api/app/services", body: { updates: [{ id: service, priceLowCents: 1, priceHighCents: 2, active: false }] }, kind: "foreign" },
    { route: "app/services/reorder", method: "POST", path: "/api/app/services/reorder", body: { ids: [service] }, kind: "foreign", refusedWith: 409 },

    // ─── no id: the caller's own business only
    { route: "app/assets", method: "POST", path: "/api/app/assets", kind: "own" },
    { route: "app/bookings", method: "GET", path: `/api/app/bookings?from=${day(-2)}&to=${day(10)}`, kind: "own" },
    { route: "app/bookings/calendar-link", method: "POST", path: "/api/app/bookings/calendar-link", kind: "own" },
    { route: "app/business", method: "POST", path: "/api/app/business", body: { name: "Another Business" }, kind: "own" },
    { route: "app/campaigns", method: "GET", path: "/api/app/campaigns", kind: "own" },
    { route: "app/campaigns", method: "POST", path: "/api/app/campaigns", body: { images: 1, videos: 0, serviceId: service }, kind: "foreign", refusedWith: 400 },
    { route: "app/onboarding/details", method: "POST", path: "/api/app/onboarding/details", body: { phone: "5125550199", addressLine: "1 Main St", city: "Austin", region: "TX", postalCode: "78701", ownerName: "Rita" }, kind: "own" },
    { route: "app/onboarding/dismiss", method: "POST", path: "/api/app/onboarding/dismiss", body: { dismissed: true }, kind: "own" },
    { route: "app/onboarding/photos", method: "GET", path: "/api/app/onboarding/photos", kind: "own" },
    { route: "app/onboarding/scan", method: "POST", path: "/api/app/onboarding/scan", body: {}, kind: "own" },
    { route: "app/onboarding/status", method: "GET", path: "/api/app/onboarding/status", kind: "own" },
    { route: "app/onboarding/step", method: "POST", path: "/api/app/onboarding/step", body: { step: "brand" }, kind: "own" },
    { route: "app/onboarding/website", method: "POST", path: "/api/app/onboarding/website", body: { facts: { name: "Rival Remodeling", websiteUrl: "", phone: "", email: "", addressLine: "", city: "", region: "", postalCode: "", serviceAreas: [], about: "" }, acceptClaims: null, keepReviews: null, keepStrengths: null }, kind: "own" },
    { route: "app/overview", method: "GET", path: "/api/app/overview?days=30", kind: "own" },
    { route: "app/posts", method: "GET", path: "/api/app/posts", kind: "own" },
    { route: "app/services", method: "GET", path: "/api/app/services", kind: "own" },
    { route: "app/services/preview", method: "POST", path: "/api/app/services/preview", body: { service: {}, answers: {} }, kind: "own" },
    { route: "app/services/reset", method: "POST", path: "/api/app/services/reset", body: { confirm: true }, kind: "own" },
    { route: "app/settings/brand-preview", method: "POST", path: "/api/app/settings/brand-preview", body: {}, kind: "own" },
    { route: "app/settings/operations", method: "PATCH", path: "/api/app/settings/operations", body: {}, kind: "own" },
    { route: "app/settings/operations/preview-slots", method: "POST", path: "/api/app/settings/operations/preview-slots", body: {}, kind: "own" },
    { route: "app/settings/profile", method: "PATCH", path: "/api/app/settings/profile", body: { section: "business", data: {} }, kind: "own" },
    { route: "app/share/qr", method: "GET", path: "/api/app/share/qr?format=svg", kind: "own" },
    { route: "app/social", method: "GET", path: "/api/app/social", kind: "own" },
    { route: "app/social/accounts/[platform]", method: "DELETE", path: "/api/app/social/accounts/facebook", params: { platform: "facebook" }, kind: "own" },
    { route: "app/social/connect", method: "POST", path: "/api/app/social/connect", body: {}, kind: "own" },
    { route: "app/social/sync", method: "POST", path: "/api/app/social/sync", kind: "own" },
    { route: "app/social/targets", method: "GET", path: "/api/app/social/targets", kind: "own" },
    { route: "app/social/targets", method: "PUT", path: "/api/app/social/targets", body: {}, kind: "own" },

    // ─── platform operators only
    { route: "admin/jobs/[id]/retry", method: "POST", path: "/api/admin/jobs/job_x/retry", params: { id: "job_x" }, kind: "admin" },
    { route: "admin/status", method: "GET", path: "/api/admin/status", kind: "admin" },
  ];
}

async function handlerFor(route: string, method: Method): Promise<Handler> {
  const load = MODULES[`/src/app/api/${route}/route.ts`];
  if (!load) throw new Error(`no route file for ${route}`);
  const handler = (await load())[method];
  if (typeof handler !== "function") throw new Error(`${route} has no ${method}`);
  return handler as Handler;
}

async function send(attempt: Attempt, cookie: string): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = { origin: ORIGIN, "x-forwarded-for": "203.0.113.50", cookie };
  if (attempt.body !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(ORIGIN + attempt.path, { method: attempt.method, headers, body: attempt.body === undefined ? undefined : JSON.stringify(attempt.body) });
  const res = await (await handlerFor(attempt.route, attempt.method))(req, { params: Promise.resolve(attempt.params ?? {}) });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, text: /json|text|svg/.test(type) ? await res.text() : "" };
}

/** Everything stored for the victim, as one comparable value. */
async function victimState(): Promise<string> {
  const db = await getDb();
  const id = victim.business.id;
  const tables = [schema.leads, schema.estimates, schema.bookings, schema.assets, schema.creatives, schema.campaigns, schema.posts, schema.services, schema.emails, schema.links] as const;
  const out: unknown[] = [await db.select().from(schema.businesses).where(eq(schema.businesses.id, id))];
  for (const table of tables) out.push(await db.select().from(table).where(eq(table.businessId, id)));
  return JSON.stringify(out);
}

/** Background work queued for the victim (by business or naming one of their objects). */
async function victimJobs(): Promise<number> {
  const db = await getDb();
  const mentioned = Object.values(ids).filter((v) => v !== ids.attackerLead);
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.jobs)
    .where(sql`${schema.jobs.businessId} = ${victim.business.id} or ${schema.jobs.payload}::text ~ ${mentioned.join("|")}`);
  return row.n;
}

describe("tenant isolation across every dashboard and admin route", () => {
  it("lists every exported method of every route file", async () => {
    const listed = new Set(attempts().map((a) => `${a.route} ${a.method}`));
    const missing: string[] = [];
    for (const [file, load] of Object.entries(MODULES)) {
      const route = file.replace(/^\/src\/app\/api\//, "").replace(/\/route\.ts$/, "");
      const mod = await load();
      for (const method of METHODS) if (typeof mod[method] === "function" && !listed.has(`${route} ${method}`)) missing.push(`${route} ${method}`);
    }
    expect(missing, "routes not yet covered by the isolation table").toEqual([]);
  });

  it("refuses the victim's ids as unknown and never shows or changes the victim's data", async () => {
    const before = await victimState();
    const jobsBefore = await victimJobs();
    const failures: string[] = [];

    for (const attempt of attempts()) {
      // The uploads route needs multipart and takes no id: covered by tests/media. Everything else is called.
      if (attempt.route === "app/assets" && attempt.method === "POST") continue;
      resetRateLimits();
      const { status, text } = await send(attempt, attacker.cookie);
      const name = `${attempt.method} ${attempt.path}`;
      if (attempt.kind === "foreign" && status !== (attempt.refusedWith ?? 404)) failures.push(`${name}: ${status} ${text.slice(0, 160)}`);
      if (attempt.kind === "admin" && status !== 403) failures.push(`${name}: ${status}, expected 403`);
      if (status >= 500) failures.push(`${name}: ${status} ${text.slice(0, 160)}`);
      for (const secret of SECRETS) if (text.includes(secret)) failures.push(`${name} leaked "${secret}"`);
    }

    expect(failures).toEqual([]);
    expect(await victimState()).toBe(before);
    expect(await victimJobs()).toBe(jobsBefore);
  });

  it("refuses every dashboard route without a session, and a signed-in user without a business", async () => {
    const { cookie: noBusiness } = await createUser();
    const failures: string[] = [];
    for (const attempt of attempts()) {
      if (attempt.route === "app/business") continue; // First-run setup: a user without a business is exactly who calls it.
      resetRateLimits();
      const anonymous = await send(attempt, "");
      if (anonymous.status !== 401) failures.push(`anonymous ${attempt.method} ${attempt.path}: ${anonymous.status}`);
      const bare = await send(attempt, noBusiness);
      // Admin routes refuse a non-admin; dashboard routes refuse a user who has not set up a business.
      if (bare.status !== 403) failures.push(`no business ${attempt.method} ${attempt.path}: ${bare.status}`);
      for (const secret of SECRETS) if (anonymous.text.includes(secret) || bare.text.includes(secret)) failures.push(`${attempt.path} leaked "${secret}"`);
    }
    expect(failures).toEqual([]);
  });
});
