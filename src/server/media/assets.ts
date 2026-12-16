import "server-only";
import path from "node:path";
import sharp, { type Sharp } from "sharp";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { getDb, schema, type DbOrTx } from "../db/client";
import { appUrl } from "../env";
import { HttpError, badRequest, tooLarge, unprocessable } from "../http/errors";
import { logger, errorMessage } from "../log";
import { sha256 } from "../security/secret";
import { storage } from "../storage";
import { contentTypeForKey, extensionForMime } from "../storage/content-type";
import { newId } from "@/lib/ids";
import type { Asset } from "../db/schema";
import type { AssetKind, PhotoAnalysis } from "@/lib/types";

const log = logger("media");

export type ImageAssetKind = "work_photo" | "logo" | "site_image" | "lead_photo";
export type RenderAssetKind = "creative_image" | "creative_video" | "creative_thumb" | "audio";
export type AssetVisibility = "public" | "private";
export type AssetVariant = "orig" | "thumb";

/** Kinds a contractor manages in the photo library; ads and customer photos are owned by their own features. */
export const LIBRARY_KINDS: readonly AssetKind[] = ["work_photo", "logo", "site_image"];

/** Hard ceiling for any image handed to the decoder; upload routes apply their own lower limits first. */
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
/** Photos a customer may attach to one quote request. */
export const MAX_DRAFT_PHOTOS = 8;

// A 48 MP phone photo must pass; a "decompression bomb" (tiny file, enormous canvas) must not.
const MAX_INPUT_PIXELS = 60_000_000;
const MAX_EDGE = 2560;
// Logos are placed small on 1080 px ads and web pages, and are stored as lossless PNG: keep them light.
const LOGO_MAX_EDGE = 1200;
const THUMB_EDGE = 480;
// librsvg draws one SVG unit per pixel at 72 DPI; sharp accepts densities up to 100000.
const SVG_BASE_DENSITY = 72;
const SVG_MAX_DENSITY = 100_000;

const RASTER_FORMATS = new Set(["jpeg", "png", "webp", "gif", "tiff", "heif"]);
/** Renders are stored untouched and served from our origin, so only inert media types are allowed (never SVG or HTML). */
const RENDER_EXTENSIONS = new Set(["jpg", "png", "webp", "mp4", "wav", "m4a", "mp3"]);

const ASK_FOR_JPG = "Please upload a JPG or PNG.";

// ───────────────────────────── image intake ─────────────────────────────

export interface SaveImageInput {
  businessId: string;
  kind: ImageAssetKind;
  visibility: AssetVisibility;
  data: Buffer;
  originalName?: string | null;
  leadId?: string | null;
  draftKey?: string | null;
}

interface Processed {
  data: Buffer;
  width: number;
  height: number;
  ext: "jpg" | "png";
}

/** HEIC/HEIF files are ISO-BMFF containers whose `ftyp` box names an HEVC brand. */
function looksLikeHeic(data: Buffer): boolean {
  if (data.length < 12 || data.toString("latin1", 4, 8) !== "ftyp") return false;
  return ["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs", "mif1", "msf1"].includes(data.toString("latin1", 8, 12));
}

/** Turns a decoder failure into a message the uploader can act on. */
function decodeError(err: unknown, data: Buffer): HttpError {
  if (err instanceof HttpError) return err;
  const reason = errorMessage(err);
  if (/pixel limit/i.test(reason)) {
    return tooLarge(`That image has too many pixels. Please upload one under ${MAX_INPUT_PIXELS / 1_000_000} megapixels.`);
  }
  if (looksLikeHeic(data)) return unprocessable(`HEIC photos cannot be read here. ${ASK_FOR_JPG}`);
  if (/unsupported image format|buffer is empty/i.test(reason)) return unprocessable(`That file is not an image we can read. ${ASK_FOR_JPG}`);
  return unprocessable(`That image looks damaged or incomplete. ${ASK_FOR_JPG}`);
}

function cleanName(name: string | null | undefined): string | null {
  if (!name) return null;
  // Browsers on Windows may send a full path; keep the file name only, without control characters
  // or bidirectional overrides (which make "photo\u202Egpj.exe" display as "photoexe.jpg").
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, 200);
  return cleaned || null;
}

/**
 * Decodes an upload and re-encodes it from pixels. Nothing from the source
 * file survives except the picture: EXIF (GPS position, device, timestamps),
 * XMP, comments and colour profiles are all dropped.
 */
async function processImage(data: Buffer, kind: ImageAssetKind): Promise<Processed> {
  if (data.length === 0) throw unprocessable(`That file is empty. ${ASK_FOR_JPG}`);
  if (data.length > MAX_IMAGE_BYTES) throw tooLarge(`That image is too large. Files can be up to ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);

  const isLogo = kind === "logo";
  try {
    const meta = await sharp(data, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    const isSvg = meta.format === "svg";
    if (isSvg ? kind === "work_photo" || kind === "lead_photo" : !RASTER_FORMATS.has(meta.format)) {
      throw unprocessable(`That file type is not supported. ${ASK_FOR_JPG}`);
    }

    let image: Sharp;
    if (isSvg) {
      // A vector has no native pixel size: render it so the long edge lands on the target instead of scaling a tiny bitmap.
      const longEdge = Math.max(meta.width, meta.height, 1);
      const density = Math.min(SVG_MAX_DENSITY, Math.max(1, (SVG_BASE_DENSITY * LOGO_MAX_EDGE) / longEdge));
      image = sharp(data, { failOn: "error", limitInputPixels: MAX_INPUT_PIXELS, density }).resize({
        width: LOGO_MAX_EDGE,
        height: LOGO_MAX_EDGE,
        fit: "inside",
      });
    } else {
      const edge = isLogo ? LOGO_MAX_EDGE : MAX_EDGE;
      // Only the first frame of an animated GIF/WebP is read (sharp's default), which is what a still photo slot needs.
      image = sharp(data, { failOn: "error", limitInputPixels: MAX_INPUT_PIXELS })
        .autoOrient()
        .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true });
    }

    // sharp converts through an embedded profile (Display P3 phones, CMYK scans) to sRGB when the profile is not kept.
    image = image.toColourspace("srgb");
    const keepAlpha = isLogo || isSvg;
    if (!keepAlpha && meta.hasAlpha) image = image.flatten({ background: "#ffffff" });
    const encoded = keepAlpha
      ? await image.png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true })
      : await image.jpeg({ quality: 88, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    return { data: encoded.data, width: encoded.info.width, height: encoded.info.height, ext: keepAlpha ? "png" : "jpg" };
  } catch (err) {
    throw decodeError(err, data);
  }
}

function thumbnail(processed: Processed): Promise<Buffer> {
  return sharp(processed.data)
    .resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();
}

async function removeObjects(keys: (string | null)[]): Promise<void> {
  const store = await storage();
  for (const key of keys) {
    if (!key) continue;
    try {
      await store.delete(key);
    } catch (err) {
      // An orphaned object costs a little space; failing the caller over it would be worse.
      log.warn("could not delete stored object: " + errorMessage(err), { key });
    }
  }
}

/**
 * Stores an uploaded picture: normalised orientation, sRGB, at most 2560 px
 * (logos 1200 px), all metadata removed, plus a 480 px WebP thumbnail.
 * Uploading the same picture again into the same place returns the existing asset.
 */
export function saveImageAsset(input: SaveImageInput): Promise<Asset> {
  return storeImage(input, null);
}

class DraftFullError extends Error {}

/**
 * `draftCap` limits how many photos one quote-form draft may hold. The check
 * runs under a lock on the draft, in the same transaction as the insert:
 * browsers upload in parallel, and a count taken outside it lets every racing
 * request through.
 */
async function storeImage(input: SaveImageInput, draftCap: number | null): Promise<Asset> {
  const processed = await processImage(input.data, input.kind);
  const hash = sha256(processed.data);
  const leadId = input.leadId ?? null;
  const draftKey = input.draftKey ?? null;
  const db = await getDb();

  // Lead photos only match within their own request: handing one customer another customer's asset id would mix up requests.
  const sameImage = and(
    eq(schema.assets.businessId, input.businessId),
    eq(schema.assets.kind, input.kind),
    eq(schema.assets.sha256, hash),
    eq(schema.assets.visibility, input.visibility),
    isNull(schema.assets.archivedAt),
    leadId ? eq(schema.assets.leadId, leadId) : isNull(schema.assets.leadId),
    draftKey ? eq(schema.assets.draftKey, draftKey) : isNull(schema.assets.draftKey),
  );
  const findSame = (q: DbOrTx) => q.select().from(schema.assets).where(sameImage).orderBy(asc(schema.assets.createdAt)).limit(1);
  const [existing] = await findSame(db);
  if (existing) return existing;

  const id = newId("ast");
  const storageKey = `b/${input.businessId}/${id}/orig.${processed.ext}`;
  const thumbKey = `b/${input.businessId}/${id}/thumb.webp`;
  const thumb = await thumbnail(processed);
  const store = await storage();
  try {
    await store.put(storageKey, processed.data, contentTypeForKey(storageKey));
    await store.put(thumbKey, thumb, contentTypeForKey(thumbKey));
    const saved = await db.transaction(async (tx) => {
      if (draftCap !== null && draftKey) {
        // Held until commit; a hash collision between two drafts only makes them wait for each other briefly.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`draft:${input.businessId}:${draftKey}`}))`);
        const [same] = await findSame(tx);
        if (same) return { asset: same, created: false };
        const [row] = await tx.select({ n: count() }).from(schema.assets).where(draftPhotos(input.businessId, draftKey));
        if ((row?.n ?? 0) >= draftCap) throw new DraftFullError();
      }
      const [asset] = await tx
        .insert(schema.assets)
        .values({
          id,
          businessId: input.businessId,
          leadId,
          draftKey,
          kind: input.kind,
          visibility: input.visibility,
          storageKey,
          thumbKey,
          mime: contentTypeForKey(storageKey),
          bytes: processed.data.length,
          width: processed.width,
          height: processed.height,
          sha256: hash,
          originalName: cleanName(input.originalName),
        })
        .returning();
      return { asset, created: true };
    });
    if (!saved.created) await removeObjects([storageKey, thumbKey]);
    return saved.asset;
  } catch (err) {
    await removeObjects([storageKey, thumbKey]);
    if (err instanceof DraftFullError) throw draftFull();
    throw err;
  }
}

export interface SaveRenderInput {
  businessId: string;
  kind: RenderAssetKind;
  data: Buffer;
  mime: string;
  width?: number;
  height?: number;
  durationMs?: number;
  visibility?: AssetVisibility;
}

/** Stores a file the app produced itself (rendered ad, video, soundtrack) byte for byte. Public unless stated: ads are meant to be seen. */
export async function saveRenderAsset(input: SaveRenderInput): Promise<Asset> {
  const ext = extensionForMime(input.mime);
  if (!RENDER_EXTENSIONS.has(ext)) throw new Error(`Unsupported render type "${input.mime}"`);
  if (input.data.length === 0) throw new Error("Refusing to store an empty render");

  const id = newId("ast");
  const storageKey = `b/${input.businessId}/${id}/orig.${ext}`;
  const store = await storage();
  const db = await getDb();
  try {
    await store.put(storageKey, input.data, contentTypeForKey(storageKey));
    const [asset] = await db
      .insert(schema.assets)
      .values({
        id,
        businessId: input.businessId,
        kind: input.kind,
        visibility: input.visibility ?? "public",
        storageKey,
        mime: contentTypeForKey(storageKey),
        bytes: input.data.length,
        width: input.width ?? null,
        height: input.height ?? null,
        durationMs: input.durationMs ?? null,
        sha256: sha256(input.data),
      })
      .returning();
    return asset;
  } catch (err) {
    await removeObjects([storageKey]);
    throw err;
  }
}

// ───────────────────────────── addressing and reading ─────────────────────────────

type Addressable = Pick<Asset, "id" | "storageKey" | "thumbKey">;

/** Storage key of a variant. Assets without a thumbnail (videos, audio) answer with the original. */
export function variantKey(asset: Pick<Asset, "storageKey" | "thumbKey">, variant: AssetVariant = "orig"): string {
  return variant === "thumb" && asset.thumbKey ? asset.thumbKey : asset.storageKey;
}

/** Which variant a requested file name refers to; null when the asset has no file of that exact name. */
export function variantForFile(asset: Pick<Asset, "storageKey" | "thumbKey">, file: string): AssetVariant | null {
  if (file === path.posix.basename(asset.storageKey)) return "orig";
  if (asset.thumbKey && file === path.posix.basename(asset.thumbKey)) return "thumb";
  return null;
}

/** Site-relative address, e.g. `/m/ast_…/orig.jpg`. The extension lets browsers and social platforms recognise the type. */
export function assetPath(asset: Addressable, variant: AssetVariant = "orig"): string {
  return `/m/${asset.id}/${path.posix.basename(variantKey(asset, variant))}`;
}

/** Absolute address for emails, social publishing and anything else that leaves the site. */
export function assetUrl(asset: Addressable, variant: AssetVariant = "orig"): string {
  return appUrl() + assetPath(asset, variant);
}

export async function readAsset(asset: Pick<Asset, "storageKey" | "thumbKey">, variant: AssetVariant = "orig"): Promise<Buffer | null> {
  const object = await (await storage()).get(variantKey(asset, variant));
  return object?.data ?? null;
}

/** Small inline preview for people who are not allowed to fetch the stored file (anonymous quote-form uploaders). */
export async function assetPreviewDataUrl(asset: Pick<Asset, "storageKey" | "thumbKey">, edge = 240): Promise<string | null> {
  const source = await readAsset(asset, "thumb");
  if (!source) return null;
  const jpeg = await sharp(source)
    .flatten({ background: "#ffffff" })
    .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 72, mozjpeg: true })
    .toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
}

/** The fields a client needs to show an asset. Addresses are site-relative so they work on any host the app is reached through. */
export function assetSummary(asset: Asset) {
  return {
    id: asset.id,
    kind: asset.kind,
    url: assetPath(asset),
    thumbUrl: assetPath(asset, "thumb"),
    width: asset.width,
    height: asset.height,
  };
}

// ───────────────────────────── queries ─────────────────────────────

/** Lookup by id alone. Callers acting for a tenant must compare `businessId` themselves. */
export async function getAsset(id: string): Promise<Asset | null> {
  const db = await getDb();
  const [asset] = await db.select().from(schema.assets).where(eq(schema.assets.id, id));
  return asset ?? null;
}

export interface ListAssetsOptions {
  limit?: number;
  /** Only photos attached to this quote request. */
  leadId?: string;
}

/**
 * A business's assets of the given kinds, archived ones excluded. Newest
 * first; a manual order set by the contractor (`sort`, lower first) wins.
 */
export async function listAssets(businessId: string, kinds: AssetKind | readonly AssetKind[], opts: ListAssetsOptions = {}): Promise<Asset[]> {
  const wanted = typeof kinds === "string" ? [kinds] : [...kinds];
  if (wanted.length === 0) return [];
  const db = await getDb();
  const query = db
    .select()
    .from(schema.assets)
    .where(
      and(
        eq(schema.assets.businessId, businessId),
        inArray(schema.assets.kind, wanted),
        isNull(schema.assets.archivedAt),
        opts.leadId ? eq(schema.assets.leadId, opts.leadId) : undefined,
      ),
    )
    .orderBy(asc(schema.assets.sort), desc(schema.assets.createdAt), desc(schema.assets.id));
  return opts.limit ? query.limit(opts.limit) : query;
}

/** Removes the row, clears logo and before/after references to it, then deletes the stored files. */
export async function deleteAsset(asset: Asset): Promise<void> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx
      .update(schema.businesses)
      .set({ logoAssetId: null, updatedAt: new Date() })
      .where(and(eq(schema.businesses.id, asset.businessId), eq(schema.businesses.logoAssetId, asset.id)));
    // A before/after partner left pointing at a deleted photo would make ads look for a picture that is gone.
    await tx
      .update(schema.assets)
      .set({ analysis: sql`jsonb_set(${schema.assets.analysis}, '{pairId}', 'null'::jsonb)` })
      .where(and(eq(schema.assets.businessId, asset.businessId), sql`${schema.assets.analysis}->>'pairId' = ${asset.id}`));
    await tx.delete(schema.assets).where(eq(schema.assets.id, asset.id));
  });
  // Row first: a leftover file is invisible, a row pointing at a missing file is a broken image.
  await removeObjects([asset.storageKey, asset.thumbKey]);
}

// ───────────────────────────── library edits ─────────────────────────────

export interface AssetPatch {
  sort?: number;
  archived?: boolean;
  analysis?: {
    stage?: PhotoAnalysis["stage"];
    serviceKey?: string | null;
    pairId?: string | null;
    caption?: string;
  };
}

/** Neutral starting point when a contractor tags a photo before (or without) automatic analysis. */
function blankAnalysis(): PhotoAnalysis {
  return { caption: "", serviceKey: null, stage: "other", quality: 3, focus: { x: 0.5, y: 0.5 }, hasPeople: false, pairId: null, tags: [] };
}

const isPhoto = (kind: AssetKind) => kind === "work_photo" || kind === "site_image";

/** Clears `pairId` on asset `id` when it still points at `partnerId`. */
async function unlinkPair(tx: DbOrTx, businessId: string, id: string, partnerId: string): Promise<void> {
  const [row] = await tx
    .select()
    .from(schema.assets)
    .where(and(eq(schema.assets.id, id), eq(schema.assets.businessId, businessId)));
  if (row?.analysis?.pairId !== partnerId) return;
  await tx.update(schema.assets).set({ analysis: { ...row.analysis, pairId: null } }).where(eq(schema.assets.id, id));
}

/**
 * Applies a contractor's edit to one of their library assets. Before/after
 * pairs are kept symmetric: pairing A with B also points B at A and releases
 * whichever photos either was paired with before.
 */
export async function updateAsset(asset: Asset, patch: AssetPatch): Promise<Asset> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const values: Partial<Pick<Asset, "sort" | "archivedAt" | "analysis">> = {};
    if (patch.sort !== undefined) values.sort = patch.sort;

    if (patch.archived !== undefined) {
      values.archivedAt = patch.archived ? (asset.archivedAt ?? new Date()) : null;
      if (patch.archived) {
        // A hidden logo must not keep appearing on ads and emails.
        await tx
          .update(schema.businesses)
          .set({ logoAssetId: null, updatedAt: new Date() })
          .where(and(eq(schema.businesses.id, asset.businessId), eq(schema.businesses.logoAssetId, asset.id)));
      }
    }

    if (patch.analysis) {
      if (!isPhoto(asset.kind)) throw unprocessable("Only photos can be tagged.");
      const current = asset.analysis ?? blankAnalysis();
      const next: PhotoAnalysis = { ...current };
      if (patch.analysis.stage !== undefined) next.stage = patch.analysis.stage;
      if (patch.analysis.caption !== undefined) next.caption = patch.analysis.caption;

      if (patch.analysis.serviceKey !== undefined) {
        if (patch.analysis.serviceKey !== null) {
          const [service] = await tx
            .select({ key: schema.services.key })
            .from(schema.services)
            .where(and(eq(schema.services.businessId, asset.businessId), eq(schema.services.key, patch.analysis.serviceKey)));
          if (!service) throw unprocessable("That service is not in your price book.", { "analysis.serviceKey": "Choose a service from your price book." });
        }
        next.serviceKey = patch.analysis.serviceKey;
      }

      if (patch.analysis.pairId !== undefined && patch.analysis.pairId !== current.pairId) {
        const pairId = patch.analysis.pairId;
        if (pairId !== null) {
          const [partner] = await tx
            .select()
            .from(schema.assets)
            .where(and(eq(schema.assets.id, pairId), eq(schema.assets.businessId, asset.businessId), isNull(schema.assets.archivedAt)));
          if (!partner || partner.id === asset.id || !isPhoto(partner.kind)) {
            throw unprocessable("Choose another photo from your library to pair with.", { "analysis.pairId": "Choose another photo from your library." });
          }
          const partnerAnalysis = partner.analysis ?? blankAnalysis();
          if (partnerAnalysis.pairId && partnerAnalysis.pairId !== asset.id) await unlinkPair(tx, asset.businessId, partnerAnalysis.pairId, partner.id);
          await tx.update(schema.assets).set({ analysis: { ...partnerAnalysis, pairId: asset.id } }).where(eq(schema.assets.id, partner.id));
        }
        if (current.pairId) await unlinkPair(tx, asset.businessId, current.pairId, asset.id);
        next.pairId = pairId;
      }
      values.analysis = next;
    }

    if (Object.keys(values).length === 0) return asset;
    const [updated] = await tx.update(schema.assets).set(values).where(eq(schema.assets.id, asset.id)).returning();
    return updated;
  });
}

// ───────────────────────────── quote-form photos ─────────────────────────────

const draftPhotos = (businessId: string, draftKey: string) =>
  and(eq(schema.assets.businessId, businessId), eq(schema.assets.kind, "lead_photo"), eq(schema.assets.draftKey, draftKey));

const draftFull = () => unprocessable(`You can attach up to ${MAX_DRAFT_PHOTOS} photos.`);

/** Photos uploaded under a quote-form draft key, whether or not the request has been submitted yet. */
export async function countDraftPhotos(businessId: string, draftKey: string): Promise<number> {
  const db = await getDb();
  const [row] = await db.select({ n: count() }).from(schema.assets).where(draftPhotos(businessId, draftKey));
  return row?.n ?? 0;
}

/**
 * Stores a customer's photo for a quote request that does not exist yet.
 * Always private: customer photos are never public and never used in ads.
 */
export async function saveDraftPhoto(input: { businessId: string; draftKey: string; data: Buffer; originalName?: string | null }): Promise<Asset> {
  // Cheap refusal before any decoding work; the binding check happens under a lock when the row is written.
  if ((await countDraftPhotos(input.businessId, input.draftKey)) >= MAX_DRAFT_PHOTOS) throw draftFull();
  return storeImage(
    { businessId: input.businessId, kind: "lead_photo", visibility: "private", data: input.data, originalName: input.originalName, draftKey: input.draftKey },
    MAX_DRAFT_PHOTOS,
  );
}

/**
 * Attaches photos uploaded before the quote request existed. Only this
 * business's unclaimed customer photos carrying the same draft key qualify,
 * and only the first MAX_DRAFT_PHOTOS ever stored under that key; any other id
 * is ignored, so a forged list cannot pull in someone else's files or more
 * photos than the form allows.
 */
export async function claimDraftPhotos(businessId: string, leadId: string, draftKey: string, assetIds: readonly string[], tx?: DbOrTx): Promise<Asset[]> {
  const ids = [...new Set(assetIds)];
  if (ids.length === 0 || !draftKey) return [];
  const db = tx ?? (await getDb());
  const firstPhotos = db
    .select({ id: schema.assets.id })
    .from(schema.assets)
    .where(draftPhotos(businessId, draftKey))
    .orderBy(asc(schema.assets.createdAt), asc(schema.assets.id))
    .limit(MAX_DRAFT_PHOTOS);
  const claimed = await db
    .update(schema.assets)
    .set({ leadId })
    .where(and(draftPhotos(businessId, draftKey), isNull(schema.assets.leadId), inArray(schema.assets.id, ids), inArray(schema.assets.id, firstPhotos)))
    .returning();
  return claimed.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
}

/**
 * Deletes customer photos (rows and files) from quote-form drafts that were
 * never submitted and were uploaded before `olderThan`, at most `limit` per
 * call. Returns how many were removed. The conditions are checked by the
 * delete itself, so a photo claimed by a request submitted at this moment stays.
 */
export async function purgeUnclaimedDraftPhotos(olderThan: Date, limit: number): Promise<number> {
  const db = await getDb();
  const abandoned = and(
    eq(schema.assets.kind, "lead_photo"),
    isNull(schema.assets.leadId),
    isNotNull(schema.assets.draftKey),
    lt(schema.assets.createdAt, olderThan),
  );
  const batch = db.select({ id: schema.assets.id }).from(schema.assets).where(abandoned).orderBy(asc(schema.assets.createdAt)).limit(limit);
  const removed = await db
    .delete(schema.assets)
    .where(and(abandoned, inArray(schema.assets.id, batch)))
    .returning({ storageKey: schema.assets.storageKey, thumbKey: schema.assets.thumbKey });
  await removeObjects(removed.flatMap((row) => [row.storageKey, row.thumbKey]));
  return removed.length;
}

// ───────────────────────────── multipart intake ─────────────────────────────

export interface UploadedFile {
  data: Buffer;
  name: string | null;
}

// Room for the text fields and multipart boundaries around the file.
const FORM_OVERHEAD_BYTES = 64 * 1024;

/**
 * Reads a multipart form with one `file` field. The body is counted while it
 * streams in, so an oversized or endless upload is refused before it is
 * buffered (`request.formData()` alone would read all of it into memory).
 */
export async function readUpload(req: Request, maxFileBytes: number): Promise<{ fields: FormData; file: UploadedFile }> {
  const limitError = () => tooLarge(`That file is too large. Each file can be up to ${Math.floor(maxFileBytes / 1024 / 1024)} MB.`);
  const contentType = req.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\b/i.test(contentType)) throw badRequest("Send the file as a multipart form upload.");
  const maxBody = maxFileBytes + FORM_OVERHEAD_BYTES;
  if (Number(req.headers.get("content-length") ?? 0) > maxBody) throw limitError();
  if (!req.body) throw badRequest("Choose a file to upload.");

  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBody) {
      await reader.cancel();
      throw limitError();
    }
    chunks.push(value);
  }

  let fields: FormData;
  try {
    fields = await new Response(Buffer.concat(chunks), { headers: { "content-type": contentType } }).formData();
  } catch {
    throw badRequest("The upload could not be read. Please try again.");
  }
  const entry = fields.get("file");
  if (entry === null || typeof entry === "string" || entry.size === 0) throw badRequest("Choose a file to upload.");
  if (entry.size > maxFileBytes) throw limitError();
  return { fields, file: { data: Buffer.from(await entry.arrayBuffer()), name: entry.name || null } };
}
