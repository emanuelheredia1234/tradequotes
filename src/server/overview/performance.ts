import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { DateTime, IANAZone } from "luxon";
import type { FunnelStep, OverviewRange, Performance, SourceRow, TopPost } from "@/components/overview/types";
import { PLATFORMS, sourceLabel } from "@/lib/labels";
import { bySource, byPost, funnel, lastDaysRange, responseTimes, timeline } from "../analytics/queries";
import { getDb, schema } from "../db/client";
import { assetPath } from "../media/assets";
import type { Business } from "../db/schema";

const TOP_POSTS = 3;

/** "under a minute", "18 min", "2 h 5 min", "3 days". */
export function durationLabel(seconds: number): string {
  if (seconds < 60) return "under a minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    const rest = minutes - hours * 60;
    return rest ? `${hours} h ${rest} min` : `${hours} h`;
  }
  return `${Math.round(hours / 24)} days`;
}

function rate(next: number, previous: number): number | null {
  return previous > 0 ? Math.min(1, next / previous) : null;
}

/** Thumbnails and headlines of the posts' ads, read in one query each. */
async function postCreatives(businessId: string, creativeIds: string[]): Promise<Map<string, { headline: string; thumbUrl: string | null }>> {
  const out = new Map<string, { headline: string; thumbUrl: string | null }>();
  if (!creativeIds.length) return out;
  const db = await getDb();
  const creatives = await db
    .select({ id: schema.creatives.id, spec: schema.creatives.spec, thumbAssetId: schema.creatives.thumbAssetId, assetId: schema.creatives.assetId })
    .from(schema.creatives)
    .where(and(eq(schema.creatives.businessId, businessId), inArray(schema.creatives.id, creativeIds)));
  const assetIds = creatives.map((c) => c.thumbAssetId ?? c.assetId).filter((id): id is string => Boolean(id));
  const assets = assetIds.length
    ? await db
        .select({ id: schema.assets.id, storageKey: schema.assets.storageKey, thumbKey: schema.assets.thumbKey })
        .from(schema.assets)
        .where(and(eq(schema.assets.businessId, businessId), inArray(schema.assets.id, assetIds)))
    : [];
  const byId = new Map(assets.map((a) => [a.id, a]));
  for (const c of creatives) {
    const asset = byId.get(c.thumbAssetId ?? c.assetId ?? "");
    // Highlight markers such as *word* are for the renderer, not for a list.
    out.set(c.id, { headline: c.spec.headline.replace(/\*/g, "").replace(/\s+/g, " ").trim(), thumbUrl: asset ? assetPath(asset, "thumb") : null });
  }
  return out;
}

/**
 * The numbers of the last `days` calendar days in the business time zone,
 * today included. Every figure comes from the analytics read models, so the
 * overview and any other report agree.
 */
export async function performance(business: Pick<Business, "id" | "timezone">, days: OverviewRange, now: Date = new Date()): Promise<Performance> {
  const zone = IANAZone.isValidZone(business.timezone) ? business.timezone : "UTC";
  const range = lastDaysRange(zone, days, now);
  const [f, sources, posts, speed, chart] = await Promise.all([
    funnel(business.id, range),
    bySource(business.id, range),
    byPost(business.id, range, { limit: 50 }),
    responseTimes(business.id, range),
    timeline({ id: business.id, timezone: zone }, range),
  ]);

  const steps: FunnelStep[] = [
    { key: "clicks", label: "Link clicks (posts and profiles)", value: f.clicks, rate: null },
    { key: "visits", label: "Quote page visits", value: f.formViews, rate: f.rates.clickToView },
    { key: "requests", label: "Requests", value: f.leads, rate: rate(f.leads, f.formViews) },
    { key: "sent", label: "Estimates sent", value: f.estimatesSent, rate: f.rates.leadToEstimate },
    { key: "opened", label: "Estimates opened", value: f.estimatesViewed, rate: f.rates.estimateToView },
    { key: "booked", label: "Visits booked", value: f.bookings, rate: f.rates.viewToBooking },
    { key: "won", label: "Jobs won", value: f.jobsWon, rate: f.rates.bookingToWon },
  ];

  const ranked = posts
    .filter((p) => p.clicks > 0 || p.leads > 0)
    .sort((a, b) => b.leads - a.leads || b.bookings - a.bookings || b.clicks - a.clicks)
    .slice(0, TOP_POSTS);
  const creatives = await postCreatives(
    business.id,
    ranked.map((p) => p.creativeId),
  );
  const topPosts: TopPost[] = ranked.map((p) => ({
    postId: p.postId,
    creativeId: p.creativeId,
    thumbUrl: creatives.get(p.creativeId)?.thumbUrl ?? null,
    headline: creatives.get(p.creativeId)?.headline ?? "Ad",
    platforms: p.platforms.map((platform) => PLATFORMS[platform]?.label ?? sourceLabel(platform)),
    publishedLabel: p.publishedAt ? DateTime.fromJSDate(p.publishedAt, { zone }).toFormat("LLL d") : null,
    clicks: p.clicks,
    requests: p.leads,
    exact: p.exactLeads,
    modeled: p.modeledLeads,
    booked: p.bookings,
  }));

  const sourceRows: SourceRow[] = sources
    .filter((s) => s.clicks > 0 || s.leads > 0)
    .map((s) => ({ platform: s.platform, label: sourceLabel(s.platform), clicks: s.clicks, requests: s.leads, exact: s.exact.leads, modeled: s.modeled.leads, booked: s.bookings, won: s.won }));

  const first = DateTime.fromJSDate(range.from, { zone });
  const last = DateTime.fromMillis(range.to.getTime() - 1, { zone });
  return {
    days,
    rangeLabel: `${first.toFormat("LLL d")} – ${last.toFormat("LLL d")}`,
    steps,
    wonValueCents: f.wonRevenueCents,
    estimateSpeed: speed.medianSecondsToEstimate === null ? null : durationLabel(speed.medianSecondsToEstimate),
    estimateSamples: speed.estimateSamples,
    replySpeed: speed.medianMinutesToFirstAction === null ? null : durationLabel(speed.medianMinutesToFirstAction * 60),
    replySamples: speed.firstActionSamples,
    chart: chart.map((d) => ({ date: d.date, label: DateTime.fromISO(d.date, { zone }).toFormat("LLL d"), requests: d.leads, bookings: d.bookings })),
    sources: sourceRows,
    topPosts,
    empty: steps.every((s) => s.value === 0),
  };
}

/** Whether the business has made any ads yet, for the wording of empty states. */
export async function hasMadeAds(businessId: string): Promise<boolean> {
  const db = await getDb();
  const [row] = await db.select({ id: schema.campaigns.id }).from(schema.campaigns).where(eq(schema.campaigns.businessId, businessId)).limit(1);
  return Boolean(row);
}
