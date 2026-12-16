import "server-only";
import { eq, inArray, sql } from "drizzle-orm";
import sharp from "sharp";
import { CREATIVE_FORMATS, type CreativeFormat, type CreativeSpec } from "@/lib/types";
import { getDb, schema } from "../db/client";
import { enqueue } from "../jobs/queue";
import type { JobContext } from "../jobs/types";
import { advertisedBadges, getBusiness, licenseLine, quoteDisplayUrl, quoteUrl } from "../businesses/service";
import { deleteAsset, getAsset, readAsset, saveRenderAsset } from "../media/assets";
import { renderImage } from "../creative/render-image";
import { isVideoTemplate } from "../creative/templates";
import type { RenderBrand, RenderInput, RenderPhotoInput } from "../creative/types";
import { errorMessage, logger } from "../log";
import type { Asset, Business, Creative } from "../db/schema";
import { refreshCampaignStatus } from "./generate";

const log = logger("render");

/** Everything about the business that an ad may show, with only confirmed claims. */
export async function renderBrand(business: Business): Promise<RenderBrand> {
  let logo: Buffer | null = null;
  if (business.logoAssetId) {
    const asset = await getAsset(business.logoAssetId);
    if (asset && asset.businessId === business.id) logo = await readAsset(asset);
  }
  const rating = business.profile.rating && business.profile.rating.value >= 4 ? { value: business.profile.rating.value, count: business.profile.rating.count } : null;
  return {
    name: business.name,
    phone: business.phone,
    displayUrl: quoteDisplayUrl(business),
    quoteUrl: quoteUrl(business),
    city: business.city,
    colors: business.brand.colors,
    fontPair: business.brand.fontPair,
    tagline: business.brand.tagline,
    badges: advertisedBadges(business).slice(0, 4),
    rating,
    licenseLine: licenseLine(business),
    logo,
  };
}

async function photoInputs(business: Business, spec: CreativeSpec): Promise<RenderPhotoInput[]> {
  if (!spec.photoIds.length) return [];
  const db = await getDb();
  const rows = await db.select().from(schema.assets).where(inArray(schema.assets.id, spec.photoIds));
  const byId = new Map(rows.filter((a) => a.businessId === business.id && a.kind !== "lead_photo").map((a) => [a.id, a]));
  const out: RenderPhotoInput[] = [];
  for (const id of spec.photoIds) {
    const asset = byId.get(id);
    if (!asset) continue;
    const data = await readAsset(asset);
    if (data) out.push({ id, data, focus: asset.analysis?.focus });
  }
  return out;
}

export async function renderInput(business: Business, spec: CreativeSpec): Promise<RenderInput> {
  return { spec, brand: await renderBrand(business), photos: await photoInputs(business, spec) };
}

async function thumbnail(jpeg: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(jpeg).resize({ width: 540, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

async function removeAssets(ids: (string | null | undefined)[]): Promise<void> {
  for (const id of new Set(ids.filter((v): v is string => Boolean(v)))) {
    const asset = await getAsset(id);
    if (asset) await deleteAsset(asset).catch((err) => log.warn("could not delete an old render", { error: errorMessage(err) }));
  }
}

/** Job: render one ad (still or video) and store the result. */
export async function renderCreativeJob(creativeId: string, ctx?: JobContext): Promise<Record<string, unknown>> {
  const db = await getDb();
  const [creative] = await db.select().from(schema.creatives).where(eq(schema.creatives.id, creativeId));
  if (!creative) return { skipped: "ad not found" };
  if (creative.archivedAt) return { skipped: "ad was removed" };
  const business = await getBusiness(creative.businessId);
  if (!business) return { skipped: "business not found" };

  const revision = creative.revision;
  await db.update(schema.creatives).set({ status: "rendering", error: null }).where(eq(schema.creatives.id, creative.id));
  const input = await renderInput(business, creative.spec);
  const previous = [creative.assetId, creative.thumbAssetId, ...Object.values(creative.variants)];
  let assetId: string;
  let thumbId: string;
  let variants: Creative["variants"] = {};

  if (isVideoTemplate(creative.spec.template)) {
    const { renderVideo } = await import("../creative/render-video");
    const video = await renderVideo(input, { onProgress: (pct) => ctx?.progress(pct, "Rendering video") });
    const stored = await saveRenderAsset({ businessId: business.id, kind: "creative_video", data: video.data, mime: video.mime, width: video.width, height: video.height, durationMs: video.durationMs });
    const thumb = await thumbnail(video.poster);
    const poster = await saveRenderAsset({ businessId: business.id, kind: "creative_thumb", data: thumb.data, mime: "image/webp", width: thumb.width, height: thumb.height });
    assetId = stored.id;
    thumbId = poster.id;
  } else {
    const image = await renderImage(input, "portrait");
    const stored = await saveRenderAsset({ businessId: business.id, kind: "creative_image", data: image.data, mime: image.mime, width: image.width, height: image.height });
    const thumb = await thumbnail(image.data);
    const small = await saveRenderAsset({ businessId: business.id, kind: "creative_thumb", data: thumb.data, mime: "image/webp", width: thumb.width, height: thumb.height });
    assetId = stored.id;
    thumbId = small.id;
    variants = { portrait: stored.id };
  }

  // If the ad was edited while this render ran, keep it queued: a newer job is already waiting.
  const [current] = await db.select({ revision: schema.creatives.revision }).from(schema.creatives).where(eq(schema.creatives.id, creative.id));
  const stale = (current?.revision ?? revision) !== revision;
  await db
    .update(schema.creatives)
    .set({ status: stale ? "queued" : "ready", assetId, thumbAssetId: thumbId, variants, renderedRevision: revision, error: null, updatedAt: new Date() })
    .where(eq(schema.creatives.id, creative.id));
  await removeAssets(previous);
  await refreshCampaignStatus(creative.campaignId);
  return { rendered: creative.kind, revision };
}

export async function markCreativeFailed(creativeId: string, error: string): Promise<void> {
  const db = await getDb();
  const [creative] = await db
    .update(schema.creatives)
    .set({ status: "failed", error: error.slice(0, 500), updatedAt: new Date() })
    .where(eq(schema.creatives.id, creativeId))
    .returning();
  await refreshCampaignStatus(creative?.campaignId ?? null);
}

/** Queues a fresh render after the ad's text, photos or template changed. */
export async function requestRender(creative: Pick<Creative, "id" | "businessId" | "kind">): Promise<void> {
  const db = await getDb();
  const [row] = await db
    .update(schema.creatives)
    .set({ status: "queued", revision: sql`${schema.creatives.revision} + 1`, approvedAt: null, updatedAt: new Date() })
    .where(eq(schema.creatives.id, creative.id))
    .returning({ revision: schema.creatives.revision });
  await enqueue("creative.render", { creativeId: creative.id }, { priority: creative.kind === "image" ? 25 : 45, dedupeKey: `render:${creative.id}:${row?.revision ?? 0}`, businessId: creative.businessId });
}

/**
 * The rendition of a still ad in another aspect ratio (Pinterest, Google
 * Business, stories), rendered on first use and remembered.
 */
export async function ensureVariant(creative: Creative, format: CreativeFormat): Promise<Asset> {
  if (creative.kind !== "image") throw new Error("Only still ads have format variants.");
  if (!(format in CREATIVE_FORMATS)) throw new Error("Unknown format.");
  const existingId = creative.variants[format];
  if (existingId) {
    const existing = await getAsset(existingId);
    if (existing) return existing;
  }
  const business = await getBusiness(creative.businessId);
  if (!business) throw new Error("Business not found");
  const image = await renderImage(await renderInput(business, creative.spec), format);
  const stored = await saveRenderAsset({ businessId: business.id, kind: "creative_image", data: image.data, mime: image.mime, width: image.width, height: image.height });
  const db = await getDb();
  // Merge into the JSON column in the database so two formats rendered at once do not overwrite each other.
  await db
    .update(schema.creatives)
    .set({ variants: sql`${schema.creatives.variants} || ${JSON.stringify({ [format]: stored.id })}::jsonb` })
    .where(eq(schema.creatives.id, creative.id));
  return stored;
}
