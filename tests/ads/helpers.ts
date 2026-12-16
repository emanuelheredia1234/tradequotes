import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import type { PhotoAnalysis, SocialPlatform } from "@/lib/types";
import { createCampaign, generateCampaignJob, listCreatives } from "@/server/campaigns/generate";
import { renderCreativeJob } from "@/server/campaigns/render";
import { getBusiness } from "@/server/businesses/service";
import { getDb, schema } from "@/server/db/client";
import type { Business, Creative, Job } from "@/server/db/schema";
import { saveImageAsset } from "@/server/media/assets";
import { ORIGIN, photo } from "../media/helpers";

export interface Reply<T> {
  status: number;
  data: T;
  error: { code: string; message: string; fields?: Record<string, string> } | undefined;
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string | string[] | undefined>> }) => Promise<Response>;

/** Calls a route handler the way the dashboard does: same-origin JSON with the session cookie. */
export async function send<T = Record<string, unknown>>(
  handler: Handler,
  method: "GET" | "POST" | "PATCH",
  pathname: string,
  opts: { cookie?: string; body?: unknown; params?: Record<string, string> } = {},
): Promise<Reply<T>> {
  const headers: Record<string, string> = { "x-forwarded-for": "203.0.113.9" };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (method !== "GET") headers.origin = ORIGIN;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(ORIGIN + pathname, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
  const data = (await res.json()) as T & { error?: Reply<T>["error"] };
  return { status: res.status, data, error: data.error };
}

function analysis(): PhotoAnalysis {
  return { caption: "Finished kitchen with new cabinets", serviceKey: null, stage: "after", quality: 4, focus: { x: 0.5, y: 0.5 }, hasPeople: false, pairId: null, tags: [] };
}

export async function addPhotos(business: Business, n: number): Promise<void> {
  const db = await getDb();
  for (let i = 0; i < n; i++) {
    const asset = await saveImageAsset({ businessId: business.id, kind: "work_photo", visibility: "public", data: await photo(1200, 900) });
    await db.update(schema.assets).set({ analysis: analysis() }).where(eq(schema.assets.id, asset.id));
  }
}

/** Plans a campaign of still ads and renders them, as the background worker would. */
export async function readyCampaign(business: Business, images = 2): Promise<{ campaignId: string; creatives: Creative[] }> {
  const campaign = await createCampaign(business, { images, videos: 0 });
  await generateCampaignJob(campaign.id, { images, videos: 0 });
  for (const creative of await listCreatives(business.id, { campaignId: campaign.id })) await renderCreativeJob(creative.id);
  return { campaignId: campaign.id, creatives: await listCreatives(business.id, { campaignId: campaign.id }) };
}

export async function creativeRow(id: string): Promise<Creative> {
  const db = await getDb();
  const [row] = await db.select().from(schema.creatives).where(eq(schema.creatives.id, id));
  return row;
}

export async function queuedRenders(creativeId: string): Promise<Job[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.type, "creative.render"), eq(schema.jobs.status, "queued")));
  return rows.filter((job) => job.payload.creativeId === creativeId);
}

export async function setProfile(business: Business, patch: Partial<Business["profile"]>): Promise<Business> {
  const db = await getDb();
  await db
    .update(schema.businesses)
    .set({ profile: { ...business.profile, ...patch } })
    .where(eq(schema.businesses.id, business.id));
  return (await getBusiness(business.id)) as Business;
}

export async function connect(business: Business, platforms: SocialPlatform[], targets: Business["social"]["targets"] = {}): Promise<Business> {
  const db = await getDb();
  const accounts = platforms.map((platform) => ({ platform, name: `@${platform}_demo`, avatarUrl: null, healthy: true }));
  await db
    .update(schema.businesses)
    .set({ social: { profile: "tq_ads_test", accounts, targets, syncedAt: new Date().toISOString() } })
    .where(eq(schema.businesses.id, business.id));
  return (await getBusiness(business.id)) as Business;
}
