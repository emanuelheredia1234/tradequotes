import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { getDb, schema } from "../db/client";
import { enqueue } from "../jobs/queue";
import type { JobContext } from "../jobs/types";
import { activeServices, completeOnboardingStep, getBusiness } from "../businesses/service";
import { listAssets } from "../media/assets";
import { hasFfmpeg } from "../creative/ffmpeg";
import { isVideoTemplate } from "../creative/templates";
import { logger } from "../log";
import type { Business, Campaign, Creative } from "../db/schema";
import { planCampaign } from "./plan";

const log = logger("campaigns");

export interface CampaignRequest {
  /** How many image and video ads to make. */
  images?: number;
  videos?: number;
  name?: string;
  /** Focus every ad on one service from the price book. */
  serviceId?: string | null;
}

/** Starts a new campaign: the plan and renders happen in the background. */
export async function createCampaign(business: Business, request: CampaignRequest = {}): Promise<Campaign> {
  const db = await getDb();
  const images = Math.max(1, Math.min(12, request.images ?? 6));
  const videos = Math.max(0, Math.min(4, request.videos ?? 2));
  const month = new Date().toLocaleString("en-US", { month: "long", timeZone: business.timezone });
  const [campaign] = await db
    .insert(schema.campaigns)
    .values({ id: newId("cmp"), businessId: business.id, name: request.name?.trim().slice(0, 80) || `${month} campaign`, status: "planning", brief: null })
    .returning();
  await enqueue("campaign.generate", { campaignId: campaign.id, images, videos, serviceId: request.serviceId ?? null }, { priority: 30, dedupeKey: `campaign:${campaign.id}`, businessId: business.id });
  return campaign;
}

/** Job: plan the campaign's ads and queue a render for each. */
export async function generateCampaignJob(campaignId: string, size: { images: number; videos: number; serviceId?: string | null }, ctx?: JobContext): Promise<Record<string, unknown>> {
  const db = await getDb();
  const [campaign] = await db.select().from(schema.campaigns).where(eq(schema.campaigns.id, campaignId));
  if (!campaign) return { skipped: "campaign not found" };
  if (campaign.status !== "planning") return { skipped: `campaign is ${campaign.status}` };
  const business = await getBusiness(campaign.businessId);
  if (!business) return { skipped: "business not found" };

  await ctx?.progress(10, "Looking at your photos and profile");
  const allPhotos = await listAssets(business.id, ["work_photo"], { limit: 60 });
  const allServices = await activeServices(business.id);
  // A focused set shows that service's work first; with too few matching photos the rest fill in.
  const focus = size.serviceId ? allServices.find((s) => s.id === size.serviceId) : undefined;
  const services = focus ? [focus] : allServices;
  const matching = focus ? allPhotos.filter((p) => p.analysis?.serviceKey === focus.key) : [];
  const photos = matching.length >= 2 ? [...matching, ...allPhotos.filter((p) => !matching.includes(p))] : allPhotos;
  const month = Number(new Date().toLocaleString("en-US", { month: "numeric", timeZone: business.timezone }));
  // Without ffmpeg only stills can be produced; say so instead of failing every video render.
  const videos = hasFfmpeg() ? size.videos : 0;
  const plan = await planCampaign({ business, services, photos, images: size.images, videos, month });
  if (!plan.creatives.length) throw new Error("No ads could be planned. Add a few photos of finished work and try again.");

  await ctx?.progress(60, "Writing the ads");
  const rows = plan.creatives.map((c) => ({
    id: newId("crv"),
    businessId: business.id,
    campaignId: campaign.id,
    kind: isVideoTemplate(c.spec.template) ? ("video" as const) : ("image" as const),
    status: "queued" as const,
    spec: c.spec,
    copy: c.copy,
  }));
  await db.transaction(async (tx) => {
    await tx.insert(schema.creatives).values(rows);
    await tx
      .update(schema.campaigns)
      .set({ status: "rendering", brief: { audience: plan.audience, strategy: plan.strategy, source: plan.source }, error: videos < size.videos ? "Video ads were skipped because ffmpeg is not installed on this server." : null })
      .where(eq(schema.campaigns.id, campaign.id));
    // Stills first: they render in a fraction of a second and give the contractor something to look at.
    for (const row of rows) {
      await enqueue("creative.render", { creativeId: row.id }, { priority: row.kind === "image" ? 40 : 60, dedupeKey: `render:${row.id}`, businessId: business.id }, tx);
    }
  });
  await completeOnboardingStep(business, "campaign");
  log.info(`campaign planned (${plan.source})`, { campaignId, creatives: rows.length });
  return { creatives: rows.length, source: plan.source };
}

export async function markCampaignFailed(campaignId: string, error: string): Promise<void> {
  const db = await getDb();
  await db.update(schema.campaigns).set({ status: "failed", error: error.slice(0, 500) }).where(and(eq(schema.campaigns.id, campaignId), eq(schema.campaigns.status, "planning")));
}

/** Marks a campaign ready once none of its ads is still waiting for a render. */
export async function refreshCampaignStatus(campaignId: string | null): Promise<void> {
  if (!campaignId) return;
  const db = await getDb();
  const pending = await db
    .select({ id: schema.creatives.id })
    .from(schema.creatives)
    // Archived ads are never rendered, so they must not hold the campaign open.
    .where(and(eq(schema.creatives.campaignId, campaignId), inArray(schema.creatives.status, ["queued", "rendering"]), isNull(schema.creatives.archivedAt)))
    .limit(1);
  if (pending.length === 0) {
    await db.update(schema.campaigns).set({ status: "ready" }).where(and(eq(schema.campaigns.id, campaignId), eq(schema.campaigns.status, "rendering")));
  }
}

export async function listCreatives(businessId: string, opts: { campaignId?: string; includeArchived?: boolean } = {}): Promise<Creative[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(schema.creatives)
    .where(opts.campaignId ? and(eq(schema.creatives.businessId, businessId), eq(schema.creatives.campaignId, opts.campaignId)) : eq(schema.creatives.businessId, businessId));
  return rows.filter((c) => opts.includeArchived || !c.archivedAt).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}
