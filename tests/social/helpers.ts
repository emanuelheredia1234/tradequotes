import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { newId } from "@/lib/ids";
import type { ConnectedAccount, CreativeSpec, SocialPlatform, SocialState } from "@/lib/types";
import { SESSION_COOKIE, createSession } from "@/server/auth/session";
import { createBusiness, getBusiness } from "@/server/businesses/service";
import { getDb, schema } from "@/server/db/client";
import type { Business, Creative, Job, PostAttempt, PostTarget } from "@/server/db/schema";

export const ORIGIN = "http://localhost:5000";

export interface Tenant {
  business: Business;
  cookie: string;
}

let counter = 0;

/** A signed-in contractor with a business whose provider profile already exists. */
export async function createTenant(name: string, social: Partial<SocialState> = {}): Promise<Tenant> {
  const db = await getDb();
  counter += 1;
  const [user] = await db
    .insert(schema.users)
    .values({ id: newId("usr"), email: `social${counter}-${Date.now()}@example.com`, passwordHash: "not-a-real-hash", name: `Owner ${counter}` })
    .returning();
  const { token } = await createSession(user.id);
  const created = await createBusiness(user, { name, tradeId: "roofing" });
  const business = await setSocial(created.id, { profile: `tq_test_${counter}`, accounts: [], targets: {}, syncedAt: new Date().toISOString(), ...social });
  return { business, cookie: `${SESSION_COOKIE}=${token}` };
}

export async function setSocial(businessId: string, social: SocialState): Promise<Business> {
  const db = await getDb();
  await db.update(schema.businesses).set({ social }).where(eq(schema.businesses.id, businessId));
  const business = await getBusiness(businessId);
  if (!business) throw new Error("business vanished");
  return business;
}

export function accounts(platforms: SocialPlatform[], unhealthy: SocialPlatform[] = []): ConnectedAccount[] {
  return platforms.map((platform) => ({ platform, name: `@${platform}_acme`, avatarUrl: null, healthy: !unhealthy.includes(platform) }));
}

const spec: CreativeSpec = {
  template: "hero",
  angle: "before_after",
  photoIds: [],
  headline: "New roof, no surprises",
  subhead: "",
  cta: "Get my estimate",
  badge: "",
  bullets: [],
  review: null,
  photoCaptions: [],
  music: "none",
  seed: 1,
};

export async function createCreative(business: Business, opts: { kind?: "image" | "video"; status?: Creative["status"]; assetId?: string | null; thumbAssetId?: string | null } = {}): Promise<Creative> {
  const db = await getDb();
  const [creative] = await db
    .insert(schema.creatives)
    .values({
      id: newId("crv"),
      businessId: business.id,
      kind: opts.kind ?? "image",
      status: opts.status ?? "ready",
      spec: opts.kind === "video" ? { ...spec, template: "showcase" } : spec,
      copy: {
        caption: "We replaced this storm-damaged roof in two days.",
        shortCaption: "Storm-damaged roof replaced in two days.",
        title: "Roof replacement",
        hashtags: ["roofing"],
        altText: "A finished roof",
      },
      assetId: opts.assetId === undefined ? newId("ast") : opts.assetId,
      thumbAssetId: opts.thumbAssetId ?? null,
    })
    .returning();
  return creative;
}

export async function targetsOf(postId: string): Promise<Record<string, PostTarget>> {
  const db = await getDb();
  const rows = await db.select().from(schema.postTargets).where(eq(schema.postTargets.postId, postId));
  return Object.fromEntries(rows.map((row) => [row.platform, row]));
}

export async function attemptsOf(postId: string): Promise<PostAttempt[]> {
  const db = await getDb();
  return db.select().from(schema.postAttempts).where(eq(schema.postAttempts.postId, postId)).orderBy(schema.postAttempts.createdAt);
}

export async function postRow(postId: string) {
  const db = await getDb();
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  return post;
}

export async function queuedJobs(type: string, key: { postId?: string; businessId?: string }): Promise<Job[]> {
  const db = await getDb();
  const rows = await db.select().from(schema.jobs).where(and(eq(schema.jobs.type, type), eq(schema.jobs.status, "queued")));
  return rows.filter((job) => (key.postId ? job.payload.postId === key.postId : job.payload.businessId === key.businessId));
}

/** Marks queued jobs done so the next assertion only sees what is queued after this point. */
export async function clearJobs(): Promise<void> {
  const db = await getDb();
  await db.update(schema.jobs).set({ status: "succeeded" }).where(eq(schema.jobs.status, "queued"));
}

export function request(method: "GET" | "POST" | "PUT" | "DELETE", pathname: string, opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}): NextRequest {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET" && !headers.origin) headers.origin = ORIGIN;
  return new NextRequest(ORIGIN + pathname, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
}

export function params<P extends Record<string, string>>(value: P): { params: Promise<P> } {
  return { params: Promise.resolve(value) };
}
