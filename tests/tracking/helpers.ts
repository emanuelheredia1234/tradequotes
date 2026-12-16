import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { createBusiness } from "@/server/businesses/service";
import { newId, newToken } from "@/lib/ids";
import type { Booking, Business, Creative, Estimate, Lead, Link, Post } from "@/server/db/schema";
import type { AdAngleKind, BookingStatus, EventType, LeadSource, LeadStatus, SocialPlatform } from "@/lib/types";

export const ORIGIN = "http://localhost:5000";

/** A real iPhone Safari user agent: the ordinary visitor. */
export const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
export const INSTAGRAM_APP = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 361.0.0.35.82 (iPhone15,3; iOS 18_1; en_US; en; scale=3.00; 1290x2796; 674117118)";
export const FACEBOOK_APP = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/489.0.0.66.81;]";
export const TIKTOK_APP = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_37.4.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US BytedanceWebview/d8a21c6";
export const LINKEDIN_APP = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.30.1234";

let counter = 0;

export async function createTenant(name: string, opts: { tradeId?: string; timezone?: string } = {}): Promise<Business> {
  const db = await getDb();
  counter += 1;
  const [user] = await db
    .insert(schema.users)
    .values({ id: newId("usr"), email: `owner${counter}-${newToken(4)}@example.com`, passwordHash: "not-a-real-hash", name: `Owner ${counter}` })
    .returning();
  return createBusiness(user, { name, tradeId: opts.tradeId ?? "roofing", timezone: opts.timezone });
}

export async function createCreative(business: Business, angle: AdAngleKind = "before_after"): Promise<Creative> {
  const db = await getDb();
  const [creative] = await db
    .insert(schema.creatives)
    .values({
      id: newId("crv"),
      businessId: business.id,
      kind: "image",
      status: "ready",
      spec: { template: "hero", angle, photoIds: [], headline: "New roof, no surprises", subhead: "", cta: "Get my estimate", badge: "", bullets: [], review: null, photoCaptions: [], music: "none", seed: 1 },
      copy: { caption: "", shortCaption: "", title: "", hashtags: [], altText: "" },
    })
    .returning();
  return creative;
}

export interface PostSeed {
  platforms: SocialPlatform[];
  publishedAt?: Date | null;
  status?: Post["status"];
  simulated?: boolean;
  angle?: AdAngleKind;
  createdAt?: Date;
}

export async function createPost(business: Business, seed: PostSeed): Promise<Post> {
  const db = await getDb();
  const creative = await createCreative(business, seed.angle);
  const publishedAt = seed.publishedAt === undefined ? new Date() : seed.publishedAt;
  const [post] = await db
    .insert(schema.posts)
    .values({
      id: newId("pst"),
      businessId: business.id,
      creativeId: creative.id,
      status: seed.status ?? (publishedAt ? "published" : "draft"),
      platforms: seed.platforms,
      publishedAt,
      simulated: seed.simulated ?? false,
      ...(seed.createdAt ? { createdAt: seed.createdAt } : {}),
    })
    .returning();
  return post;
}

export interface LeadSeed {
  createdAt: Date;
  status?: LeadStatus;
  source?: LeadSource;
  wonValueCents?: number | null;
  /** Minutes after the request at which the contractor first acted on it. */
  firstActionAfterMinutes?: number;
}

export async function createLead(business: Business, seed: LeadSeed): Promise<Lead> {
  const db = await getDb();
  counter += 1;
  const [lead] = await db
    .insert(schema.leads)
    .values({
      id: newId("led"),
      businessId: business.id,
      publicToken: newToken(24),
      status: seed.status ?? "new",
      name: `Homeowner ${counter}`,
      email: `homeowner${counter}@example.com`,
      serviceName: "Roof repair",
      source: seed.source ?? {},
      wonValueCents: seed.wonValueCents ?? null,
      firstActionAt: seed.firstActionAfterMinutes === undefined ? null : new Date(seed.createdAt.getTime() + seed.firstActionAfterMinutes * 60_000),
      createdAt: seed.createdAt,
    })
    .returning();
  return lead;
}

/** An estimate whose timestamps are given in seconds after the request arrived. */
export async function createEstimate(lead: Lead, seconds: { sent?: number; shown?: number; viewed?: number }): Promise<Estimate> {
  const db = await getDb();
  const after = (s: number | undefined) => (s === undefined ? null : new Date(lead.createdAt.getTime() + s * 1000));
  const [estimate] = await db
    .insert(schema.estimates)
    .values({
      id: newId("est"),
      businessId: lead.businessId,
      leadId: lead.id,
      status: seconds.sent === undefined ? "pending_review" : "sent",
      sentAt: after(seconds.sent),
      shownAt: after(seconds.shown),
      firstViewedAt: after(seconds.viewed),
    })
    .returning();
  return estimate;
}

export async function createBooking(lead: Lead, seed: { createdAt: Date; status?: BookingStatus }): Promise<Booking> {
  const db = await getDb();
  const startsAt = new Date(seed.createdAt.getTime() + 3 * 86_400_000);
  const [booking] = await db
    .insert(schema.bookings)
    .values({
      id: newId("bkg"),
      businessId: lead.businessId,
      leadId: lead.id,
      status: seed.status ?? "confirmed",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 3_600_000),
      timezone: "America/Los_Angeles",
      manageToken: newToken(24),
      createdAt: seed.createdAt,
    })
    .returning();
  return booking;
}

export async function addEvents(
  business: Business,
  type: EventType,
  createdAt: Date,
  rows: { visitorId?: string; linkCode?: string }[],
): Promise<void> {
  const db = await getDb();
  await db.insert(schema.events).values(rows.map((row) => ({ businessId: business.id, type, createdAt, visitorId: row.visitorId ?? null, linkCode: row.linkCode ?? null })));
}

export async function eventsOf(businessId: string): Promise<(typeof schema.events.$inferSelect)[]> {
  const db = await getDb();
  return db.select().from(schema.events).where(eq(schema.events.businessId, businessId)).orderBy(schema.events.id);
}

export async function linkByCode(code: string): Promise<Link | undefined> {
  const db = await getDb();
  const [link] = await db.select().from(schema.links).where(eq(schema.links.code, code));
  return link;
}

export function request(pathname: string, init: { method?: "GET" | "HEAD" | "POST"; headers?: Record<string, string>; body?: string } = {}): NextRequest {
  return new NextRequest(ORIGIN + pathname, { method: init.method ?? "GET", headers: init.headers, body: init.body });
}
