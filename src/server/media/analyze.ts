import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import sharp from "sharp";
import { z } from "zod";
import type { PhotoAnalysis } from "@/lib/types";
import { truncate } from "@/lib/format";
import { AiUnavailableError, aiAvailable, generateStructured, type AiImage } from "../ai/client";
import { getDb, schema } from "../db/client";
import { activeServices, completeOnboardingStep, getBusiness } from "../businesses/service";
import { getPack } from "../trades";
import { errorMessage, logger } from "../log";
import type { Asset } from "../db/schema";
import { readAsset } from "./assets";

const log = logger("photo-analysis");
const BATCH = 6;
const MAX_PER_RUN = 30;

/** What can be told about a photo without a vision model: sharpness, size and where the eye goes. */
export async function basicAnalysis(data: Buffer): Promise<PhotoAnalysis> {
  const image = sharp(data, { failOn: "none" }).rotate();
  const meta = await image.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  let sharpness = 0;
  let focus = { x: 0.5, y: 0.5 };
  try {
    const stats = await image.clone().resize({ width: 512, withoutEnlargement: true }).stats();
    sharpness = stats.sharpness ?? 0;
    // The attention crop reports the most salient point; use it as the focal point for cropping.
    const side = Math.max(64, Math.min(width, height));
    const { info } = await sharp(data, { failOn: "none" })
      .rotate()
      .resize({ width: Math.min(side, 256), height: Math.min(side, 256), fit: "cover", position: sharp.strategy.attention })
      .toBuffer({ resolveWithObject: true });
    const attention = info as typeof info & { attentionX?: number; attentionY?: number };
    if (attention.attentionX !== undefined && attention.attentionY !== undefined && width && height) {
      focus = { x: Math.min(1, Math.max(0, attention.attentionX / width)), y: Math.min(1, Math.max(0, attention.attentionY / height)) };
    }
  } catch (err) {
    log.debug("image statistics unavailable", { error: errorMessage(err) });
  }
  const longSide = Math.max(width, height);
  let quality = 3;
  if (longSide < 700) quality = 1;
  else if (longSide < 1000) quality = 2;
  else if (longSide >= 1600 && sharpness >= 1.2) quality = 4;
  if (sharpness > 0 && sharpness < 0.5) quality = Math.max(1, quality - 1);
  return { caption: "", serviceKey: null, stage: "after", quality, focus, hasPeople: false, pairId: null, tags: [] };
}

const aiSchema = z.object({
  photos: z.array(
    z.object({
      index: z.number().describe("Position of the photo in the request, starting at 0."),
      caption: z.string().describe("What the photo shows, 2-6 words, e.g. 'Walk-in tile shower'. No brand names, no claims."),
      service_key: z.string().nullable().describe("The price-book key this work belongs to, or null."),
      stage: z.enum(["before", "after", "progress", "team", "other"]).describe("before = old or damaged state; after = finished work; progress = work under way; team = people or vehicles; other = anything else."),
      quality: z.number().describe("1-5: how well it works as advertising imagery (sharp, well lit, shows the work clearly)."),
      has_people: z.boolean().describe("True when an identifiable face is prominent."),
      focus_x: z.number().describe("Horizontal position of the main subject, 0 (left) to 1 (right)."),
      focus_y: z.number().describe("Vertical position of the main subject, 0 (top) to 1 (bottom)."),
      tags: z.array(z.string()).describe("Up to 4 lowercase keywords."),
    }),
  ),
  pairs: z
    .array(z.object({ before: z.number(), after: z.number() }))
    .describe("Index pairs that clearly show the SAME space before and after the work. Leave empty unless you are confident."),
});

const SYSTEM = `You label a contractor's job photos so they can be used in ads. Describe only what is visible. Be strict about quality: blurry, dark, cluttered or badly framed photos score 1-2. A before/after pair must be the same room or structure from a similar angle; when unsure, do not pair.`;

const clamp01 = (v: number, fallback: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);

async function describeBatch(batch: { asset: Asset; data: Buffer; basic: PhotoAnalysis }[], serviceKeys: { key: string; name: string }[], tradeName: string): Promise<Map<string, PhotoAnalysis>> {
  const images: AiImage[] = [];
  for (const item of batch) {
    images.push({ data: await sharp(item.data, { failOn: "none" }).rotate().resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer(), mediaType: "image/jpeg" });
  }
  const prompt = [
    `Trade: ${tradeName}. ${batch.length} photo(s) follow in order (index 0 to ${batch.length - 1}).`,
    "Price-book services (key: name):",
    ...serviceKeys.map((s) => `- ${s.key}: ${s.name}`),
  ].join("\n");
  const result = await generateStructured({ purpose: "photo-tags", schema: aiSchema, system: SYSTEM, prompt, images, effort: "low", timeoutMs: 90_000 });
  const out = new Map<string, PhotoAnalysis>();
  const known = new Set(serviceKeys.map((s) => s.key));
  for (const p of result.data.photos) {
    const item = batch[p.index];
    if (!item) continue;
    out.set(item.asset.id, {
      caption: truncate(p.caption.replace(/[\r\n]+/g, " ").trim(), 60),
      serviceKey: p.service_key && known.has(p.service_key) ? p.service_key : null,
      stage: p.stage,
      quality: Math.round(Math.min(5, Math.max(1, Number.isFinite(p.quality) ? p.quality : item.basic.quality))),
      focus: { x: clamp01(p.focus_x, item.basic.focus.x), y: clamp01(p.focus_y, item.basic.focus.y) },
      hasPeople: p.has_people,
      pairId: null,
      tags: p.tags.map((t) => t.toLowerCase().trim().slice(0, 24)).filter(Boolean).slice(0, 4),
    });
  }
  for (const pair of result.data.pairs) {
    const before = batch[pair.before];
    const after = batch[pair.after];
    if (!before || !after || before === after) continue;
    const b = out.get(before.asset.id);
    const a = out.get(after.asset.id);
    if (!a || !b || a.pairId || b.pairId) continue;
    b.stage = "before";
    a.stage = "after";
    b.pairId = after.asset.id;
    a.pairId = before.asset.id;
  }
  return out;
}

/**
 * Job: label work photos (what they show, before/after, quality, focal point).
 * An empty id list means every photo that has no labels yet.
 */
export async function analyzePhotosJob(businessId: string, assetIds: string[]): Promise<Record<string, unknown>> {
  const db = await getDb();
  const business = await getBusiness(businessId);
  if (!business) return { skipped: "business not found" };
  const kinds = ["work_photo", "site_image"] as const;
  const rows = assetIds.length
    ? await db.select().from(schema.assets).where(and(eq(schema.assets.businessId, businessId), inArray(schema.assets.id, assetIds)))
    : await db
        .select()
        .from(schema.assets)
        .where(and(eq(schema.assets.businessId, businessId), inArray(schema.assets.kind, [...kinds]), isNull(schema.assets.analysis), isNull(schema.assets.archivedAt)));
  const targets = rows.filter((a) => (kinds as readonly string[]).includes(a.kind)).slice(0, MAX_PER_RUN);
  if (!targets.length) return { analyzed: 0 };

  const loaded: { asset: Asset; data: Buffer; basic: PhotoAnalysis }[] = [];
  for (const asset of targets) {
    const data = await readAsset(asset);
    if (data) loaded.push({ asset, data, basic: await basicAnalysis(data) });
  }

  const services = (await activeServices(businessId)).map((s) => ({ key: s.key, name: s.name }));
  const tradeName = getPack(business.tradeId).name;
  let usedAi = 0;
  for (let i = 0; i < loaded.length; i += BATCH) {
    const batch = loaded.slice(i, i + BATCH);
    let described = new Map<string, PhotoAnalysis>();
    if (aiAvailable()) {
      try {
        described = await describeBatch(batch, services, tradeName);
        usedAi += described.size;
      } catch (err) {
        if (!(err instanceof AiUnavailableError)) log.warn("photo labelling failed; keeping basic analysis", { error: errorMessage(err) });
      }
    }
    for (const item of batch) {
      const analysis = described.get(item.asset.id) ?? { ...item.basic, ...(item.asset.analysis ? { caption: item.asset.analysis.caption, stage: item.asset.analysis.stage, pairId: item.asset.analysis.pairId, serviceKey: item.asset.analysis.serviceKey } : {}) };
      await db.update(schema.assets).set({ analysis }).where(eq(schema.assets.id, item.asset.id));
    }
  }
  if (loaded.some((l) => l.asset.kind === "work_photo")) await completeOnboardingStep(business, "photos");
  return { analyzed: loaded.length, withAi: usedAi };
}
