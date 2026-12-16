import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { getBusiness, updateBusiness } from "@/server/businesses/service";
import { HttpError } from "@/server/http/errors";
import {
  MAX_DRAFT_PHOTOS,
  MAX_IMAGE_BYTES,
  assetPath,
  assetPreviewDataUrl,
  assetUrl,
  claimDraftPhotos,
  countDraftPhotos,
  deleteAsset,
  getAsset,
  listAssets,
  readAsset,
  saveDraftPhoto,
  saveImageAsset,
  saveRenderAsset,
  updateAsset,
} from "@/server/media/assets";
import type { Asset } from "@/server/db/schema";
import { createTenant, photo, useLocalStorage, type Tenant } from "./helpers";

let storageDir: string;
let cleanup: () => Promise<void>;
let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  ({ dir: storageDir, cleanup } = await useLocalStorage());
  acme = await createTenant("Acme Roofing");
  rival = await createTenant("Rival Plumbing");
});

afterAll(async () => {
  await closeDb();
  await cleanup();
});

const workPhoto = (data: Buffer, businessId = acme.business.id) => saveImageAsset({ businessId, kind: "work_photo", visibility: "public", data });

async function stored(asset: Asset, variant: "orig" | "thumb" = "orig"): Promise<Buffer> {
  const data = await readAsset(asset, variant);
  if (!data) throw new Error("stored file is missing");
  return data;
}

async function pixel(image: Buffer, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return [...data.subarray(at, at + info.channels)];
}

async function rejection(promise: Promise<unknown>): Promise<HttpError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof HttpError)) throw new Error("expected an HttpError, got " + String(err));
  return err;
}

/** Raw sensor-orientation picture: left half red, right half blue, tagged "rotate 90° clockwise to display" with a GPS position. */
async function phonePhoto(): Promise<Buffer> {
  const width = 400;
  const height = 200;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 3;
      raw[at] = x < width / 2 ? 255 : 0;
      raw[at + 2] = x < width / 2 ? 0 : 255;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 95 })
    .withExif({
      IFD0: { Make: "PhoneCo", Model: "Phone 15" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 2646/100", GPSLongitudeRef: "W", GPSLongitude: "0/1 7/1 3996/100" },
    })
    .withMetadata({ orientation: 6 })
    .toBuffer();
}

describe("saveImageAsset", () => {
  it("removes EXIF, GPS and every other metadata block from the stored files", async () => {
    const source = await phonePhoto();
    const before = await sharp(source).metadata();
    expect(before.orientation).toBe(6);
    expect(before.exif?.includes("PhoneCo")).toBe(true);
    // Tag 0x8825 (little-endian) is the pointer to the GPS block.
    expect(before.exif?.includes(Buffer.from([0x25, 0x88]))).toBe(true);

    const asset = await workPhoto(source);
    for (const variant of ["orig", "thumb"] as const) {
      const file = await stored(asset, variant);
      const meta = await sharp(file).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.iptc).toBeUndefined();
      expect(meta.icc).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
      expect(file.includes("PhoneCo")).toBe(false);
      expect(file.includes("Exif")).toBe(false);
    }
  });

  it("bakes the EXIF rotation into the pixels", async () => {
    const asset = await workPhoto(await phonePhoto());
    expect([asset.width, asset.height]).toEqual([200, 400]);
    const file = await stored(asset);
    // Orientation 6 puts the raw left edge at the top of the displayed picture.
    const [topR, , topB] = await pixel(file, 100, 40);
    const [bottomR, , bottomB] = await pixel(file, 100, 360);
    expect(topR).toBeGreaterThan(200);
    expect(topB).toBeLessThan(60);
    expect(bottomB).toBeGreaterThan(200);
    expect(bottomR).toBeLessThan(60);
  });

  it("stores photos as JPEG inside 2560 px with a 480 px WebP thumbnail", async () => {
    const asset = await workPhoto(await photo(4000, 3000));
    expect(asset).toMatchObject({ kind: "work_photo", visibility: "public", mime: "image/jpeg", width: 2560, height: 1920, businessId: acme.business.id });
    expect(asset.storageKey).toBe(`b/${acme.business.id}/${asset.id}/orig.jpg`);
    expect(asset.thumbKey).toBe(`b/${acme.business.id}/${asset.id}/thumb.webp`);

    const orig = await stored(asset);
    expect(asset.bytes).toBe(orig.length);
    expect(await sharp(orig).metadata()).toMatchObject({ format: "jpeg", width: 2560, height: 1920, space: "srgb" });
    expect(await sharp(await stored(asset, "thumb")).metadata()).toMatchObject({ format: "webp", width: 480, height: 360 });
    // The local driver really wrote both objects under the configured directory.
    await expect(fs.stat(path.join(storageDir, asset.storageKey))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(storageDir, asset.thumbKey ?? ""))).resolves.toBeTruthy();
  });

  it("never enlarges a small photo", async () => {
    const asset = await workPhoto(await photo(320, 200));
    expect([asset.width, asset.height]).toEqual([320, 200]);
    expect(await sharp(await stored(asset, "thumb")).metadata()).toMatchObject({ width: 320, height: 200 });
  });

  it("converts wide-gamut pictures to sRGB instead of just dropping the profile", async () => {
    const red = { r: 255, g: 0, b: 0 };
    const p3 = await sharp({ create: { width: 64, height: 64, channels: 3, background: red } }).withIccProfile("p3").png().toBuffer();
    // In Display P3 coordinates pure sRGB red is a visibly different triple.
    const raw = await sharp(p3).keepIccProfile().raw().toBuffer();
    expect(raw[0]).toBeLessThan(245);
    expect(raw[1]).toBeGreaterThan(30);

    const file = await stored(await workPhoto(p3));
    const [r, g, b] = await pixel(file, 10, 10);
    expect(r).toBeGreaterThan(248);
    expect(g).toBeLessThan(12);
    expect(b).toBeLessThan(12);
  });

  it("flattens a transparent photo onto white", async () => {
    const clear = await sharp({ create: { width: 80, height: 80, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const asset = await workPhoto(clear);
    expect(asset.mime).toBe("image/jpeg");
    const [r, g, b] = await pixel(await stored(asset), 40, 40);
    expect(Math.min(r, g, b)).toBeGreaterThan(250);
  });

  it("keeps the first frame of an animated GIF", async () => {
    const frame = (background: string) => sharp({ create: { width: 60, height: 40, channels: 3, background } }).png().toBuffer();
    const gif = await sharp([await frame("#00c800"), await frame("#0000ff")], { join: { animated: true } }).gif().toBuffer();
    expect((await sharp(gif).metadata()).pages).toBe(2);
    const asset = await workPhoto(gif);
    expect([asset.width, asset.height, asset.mime]).toEqual([60, 40, "image/jpeg"]);
    const [r, g, b] = await pixel(await stored(asset), 30, 20);
    expect(g).toBeGreaterThan(180);
    expect(r + b).toBeLessThan(60);
  });

  it("accepts WebP, AVIF and TIFF", async () => {
    const base = sharp({ create: { width: 90, height: 60, channels: 3, background: "#336699" } });
    for (const source of [await base.clone().webp().toBuffer(), await base.clone().avif().toBuffer(), await base.clone().tiff().toBuffer()]) {
      const asset = await saveImageAsset({ businessId: rival.business.id, kind: "site_image", visibility: "public", data: source });
      expect([asset.width, asset.height, asset.mime]).toEqual([90, 60, "image/jpeg"]);
    }
  });

  it("keeps logo transparency as PNG, capped at 1200 px", async () => {
    const mark = await sharp({ create: { width: 300, height: 300, channels: 4, background: { r: 200, g: 20, b: 20, alpha: 1 } } }).png().toBuffer();
    const logo = await sharp({ create: { width: 1800, height: 900, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: mark, left: 750, top: 300 }])
      .png()
      .toBuffer();
    const asset = await saveImageAsset({ businessId: acme.business.id, kind: "logo", visibility: "public", data: logo, originalName: "logo.png" });
    expect(asset).toMatchObject({ kind: "logo", mime: "image/png", width: 1200, height: 600 });
    expect(asset.storageKey.endsWith("/orig.png")).toBe(true);

    const orig = await stored(asset);
    expect(await sharp(orig).metadata()).toMatchObject({ format: "png", hasAlpha: true });
    expect((await pixel(orig, 5, 5))[3]).toBe(0);
    expect(await pixel(orig, 600, 300)).toEqual([200, 20, 20, 255]);
    const thumb = await stored(asset, "thumb");
    expect(await sharp(thumb).metadata()).toMatchObject({ format: "webp", hasAlpha: true, width: 480 });
    expect((await pixel(thumb, 2, 2))[3]).toBe(0);
  });

  it("rasterises an SVG logo sharply at 1200 px and refuses SVG as a photo", async () => {
    const svg = Buffer.from(
      // Icon-sized on purpose: scaling a 24 px bitmap up to 1200 px would smear the edge checked below.
      `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="12" viewBox="0 0 24 12"><rect x="0" y="0" width="12" height="12" fill="#0050ff"/></svg>`,
    );
    const asset = await saveImageAsset({ businessId: acme.business.id, kind: "logo", visibility: "public", data: svg });
    expect(asset).toMatchObject({ mime: "image/png", width: 1200, height: 600 });
    const orig = await stored(asset);
    // A vector rendered at full density has a hard edge: solid one pixel left of it, empty a few pixels right.
    expect(await pixel(orig, 596, 300)).toEqual([0, 80, 255, 255]);
    expect((await pixel(orig, 604, 300))[3]).toBe(0);

    const err = await rejection(workPhoto(svg));
    expect(err.status).toBe(422);
  });

  it("rejects files that are not images with 422 and a usable message", async () => {
    for (const data of [Buffer.from("%PDF-1.7 definitely not a picture"), Buffer.from("<html><script>alert(1)</script></html>"), Buffer.alloc(0)]) {
      const err = await rejection(workPhoto(data));
      expect(err.status).toBe(422);
      expect(err.message).toMatch(/JPG or PNG/);
    }
  });

  it("rejects a damaged image with 422", async () => {
    const noisy = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#777", noise: { type: "gaussian", mean: 128, sigma: 40 } } })
      .jpeg()
      .toBuffer();
    const err = await rejection(workPhoto(noisy.subarray(0, Math.floor(noisy.length / 2))));
    expect(err.status).toBe(422);
    expect(err.message).toMatch(/damaged/);
  });

  it("asks for JPG or PNG when a HEIC file cannot be decoded", async () => {
    // Container header of an iPhone HEIC file without a decodable HEVC payload.
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(4), Buffer.from("mif1heic"), Buffer.alloc(256)]);
    const err = await rejection(workPhoto(heic));
    expect(err.status).toBe(422);
    expect(err.message).toMatch(/HEIC/);
    expect(err.message).toMatch(/JPG or PNG/);
  });

  it("rejects an oversized file with 413 before decoding", async () => {
    const err = await rejection(workPhoto(Buffer.alloc(MAX_IMAGE_BYTES + 1, 1)));
    expect(err.status).toBe(413);
  });

  it("rejects decompression-bomb dimensions with 413", async () => {
    // 64 megapixels of one colour compress to well under a megabyte.
    const bomb = await sharp({ create: { width: 8000, height: 8000, channels: 3, background: "#000000" } }).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const before = await listAssets(rival.business.id, ["work_photo"]);
    const err = await rejection(workPhoto(bomb, rival.business.id));
    expect(err.status).toBe(413);
    expect(err.message).toMatch(/megapixels/);
    expect(await listAssets(rival.business.id, ["work_photo"])).toHaveLength(before.length);
  });

  it("returns the existing asset when the same picture is uploaded again", async () => {
    const data = await photo();
    const first = await workPhoto(data);
    const again = await workPhoto(data);
    expect(again.id).toBe(first.id);
    expect(first.sha256).toMatch(/^[0-9a-f]{64}$/);

    const db = await getDb();
    expect(await db.select().from(schema.assets).where(eq(schema.assets.sha256, first.sha256 ?? ""))).toHaveLength(1);
  });

  it("does not deduplicate across businesses, kinds or archived assets", async () => {
    const data = await photo();
    const first = await workPhoto(data);
    expect((await workPhoto(data, rival.business.id)).id).not.toBe(first.id);
    expect((await saveImageAsset({ businessId: acme.business.id, kind: "site_image", visibility: "public", data })).id).not.toBe(first.id);

    await updateAsset(first, { archived: true });
    const fresh = await workPhoto(data);
    expect(fresh.id).not.toBe(first.id);
    expect(fresh.sha256).toBe(first.sha256);
  });

  it("keeps customer photos of different requests apart even when they are identical", async () => {
    const data = await photo();
    const save = (draftKey: string) => saveImageAsset({ businessId: acme.business.id, kind: "lead_photo", visibility: "private", data, draftKey });
    const one = await save("draft-key-aaaaaaaaaaaa");
    const two = await save("draft-key-bbbbbbbbbbbb");
    expect(two.id).not.toBe(one.id);
    expect((await save("draft-key-aaaaaaaaaaaa")).id).toBe(one.id);
  });

  it("stores only the file name of the original, never a path", async () => {
    const asset = await saveImageAsset({ businessId: acme.business.id, kind: "work_photo", visibility: "public", data: await photo(), originalName: "C:\\Users\\sam\\Pictures\\deck\u0007 final.jpg" });
    expect(asset.originalName).toBe("deck final.jpg");
  });
});

describe("saveRenderAsset", () => {
  it("stores the bytes untouched and public by default", async () => {
    const data = Buffer.from("not really an mp4, but it must come back byte for byte");
    const asset = await saveRenderAsset({ businessId: acme.business.id, kind: "creative_video", data, mime: "video/mp4", width: 1080, height: 1920, durationMs: 12_000 });
    expect(asset).toMatchObject({ kind: "creative_video", visibility: "public", mime: "video/mp4", width: 1080, height: 1920, durationMs: 12_000, bytes: data.length, thumbKey: null });
    expect(asset.storageKey).toBe(`b/${acme.business.id}/${asset.id}/orig.mp4`);
    expect((await readAsset(asset))?.equals(data)).toBe(true);
    // Without a thumbnail the "thumb" variant falls back to the file itself.
    expect((await readAsset(asset, "thumb"))?.equals(data)).toBe(true);
    expect(assetPath(asset, "thumb")).toBe(`/m/${asset.id}/orig.mp4`);
  });

  it("can be private and maps audio types to their extension", async () => {
    const asset = await saveRenderAsset({ businessId: acme.business.id, kind: "audio", data: Buffer.from("RIFFxxxxWAVE"), mime: "audio/wav", visibility: "private" });
    expect(asset.visibility).toBe("private");
    expect(asset.storageKey.endsWith("/orig.wav")).toBe(true);
  });

  it("refuses types that could run as a page on our origin", async () => {
    const base = { businessId: acme.business.id, kind: "creative_image" as const, data: Buffer.from("<svg/>") };
    await expect(saveRenderAsset({ ...base, mime: "image/svg+xml" })).rejects.toThrow(/Unsupported/);
    await expect(saveRenderAsset({ ...base, mime: "text/html" })).rejects.toThrow(/Unsupported/);
    await expect(saveRenderAsset({ ...base, data: Buffer.alloc(0), mime: "image/png" })).rejects.toThrow(/empty/);
  });
});

describe("addresses", () => {
  it("builds site-relative and absolute addresses with the stored file name", async () => {
    const asset = await workPhoto(await photo());
    expect(assetPath(asset)).toBe(`/m/${asset.id}/orig.jpg`);
    expect(assetPath(asset, "thumb")).toBe(`/m/${asset.id}/thumb.webp`);
    expect(assetUrl(asset)).toBe(`http://localhost:5000/m/${asset.id}/orig.jpg`);
    expect(assetUrl(asset, "thumb")).toBe(`http://localhost:5000/m/${asset.id}/thumb.webp`);
  });

  it("makes a small inline JPEG preview", async () => {
    const asset = await workPhoto(await photo(2000, 1000));
    const url = await assetPreviewDataUrl(asset);
    expect(url?.startsWith("data:image/jpeg;base64,")).toBe(true);
    const meta = await sharp(Buffer.from((url ?? "").split(",")[1], "base64")).metadata();
    expect(meta).toMatchObject({ format: "jpeg", width: 240, height: 120 });
  });
});

describe("listAssets and deleteAsset", () => {
  it("lists newest first, honours a manual order and leaves out archived and foreign assets", async () => {
    const tenant = await createTenant("Listing Co");
    const save = async () => workPhoto(await photo(), tenant.business.id);
    const a = await save();
    const b = await save();
    const c = await save();
    const logo = await saveImageAsset({ businessId: tenant.business.id, kind: "logo", visibility: "public", data: await photo() });
    // Insert order alone can tie on the timestamp; make the ages explicit.
    const db = await getDb();
    for (const [asset, minutesAgo] of [[a, 30], [b, 20], [c, 10]] as const) {
      await db.update(schema.assets).set({ createdAt: new Date(Date.now() - minutesAgo * 60_000) }).where(eq(schema.assets.id, asset.id));
    }

    expect((await listAssets(tenant.business.id, ["work_photo"])).map((x) => x.id)).toEqual([c.id, b.id, a.id]);
    expect((await listAssets(tenant.business.id, "work_photo", { limit: 2 })).map((x) => x.id)).toEqual([c.id, b.id]);
    expect((await listAssets(tenant.business.id, ["work_photo", "logo"])).map((x) => x.id).sort()).toEqual([a.id, b.id, c.id, logo.id].sort());
    expect(await listAssets(tenant.business.id, [])).toEqual([]);

    await updateAsset(c, { sort: 5 });
    expect((await listAssets(tenant.business.id, ["work_photo"])).map((x) => x.id)).toEqual([b.id, a.id, c.id]);

    await updateAsset(b, { archived: true });
    expect((await listAssets(tenant.business.id, ["work_photo"])).map((x) => x.id)).toEqual([a.id, c.id]);
    expect((await getAsset(b.id))?.archivedAt).toBeInstanceOf(Date);
    await updateAsset((await getAsset(b.id)) as Asset, { archived: false });
    expect((await getAsset(b.id))?.archivedAt).toBeNull();
  });

  it("deletes the row and both stored files, and clears a logo reference", async () => {
    const tenant = await createTenant("Delete Co");
    const logo = await saveImageAsset({ businessId: tenant.business.id, kind: "logo", visibility: "public", data: await photo() });
    await updateBusiness(tenant.business.id, { logoAssetId: logo.id });

    await deleteAsset(logo);
    expect(await getAsset(logo.id)).toBeNull();
    expect(await readAsset(logo)).toBeNull();
    expect(await readAsset(logo, "thumb")).toBeNull();
    await expect(fs.stat(path.join(storageDir, logo.storageKey))).rejects.toThrow();
    expect((await getBusiness(tenant.business.id))?.logoAssetId).toBeNull();
  });

  it("archiving the current logo stops it being the logo", async () => {
    const tenant = await createTenant("Archive Co");
    const logo = await saveImageAsset({ businessId: tenant.business.id, kind: "logo", visibility: "public", data: await photo() });
    await updateBusiness(tenant.business.id, { logoAssetId: logo.id });
    await updateAsset(logo, { archived: true });
    expect((await getBusiness(tenant.business.id))?.logoAssetId).toBeNull();
  });
});

describe("updateAsset analysis", () => {
  it("fills in a neutral analysis and validates the service against the price book", async () => {
    const tenant = await createTenant("Tagging Co");
    const asset = await workPhoto(await photo(), tenant.business.id);
    const db = await getDb();
    const [service] = await db.select().from(schema.services).where(eq(schema.services.businessId, tenant.business.id)).limit(1);

    const updated = await updateAsset(asset, { analysis: { stage: "after", caption: "New cedar deck", serviceKey: service.key } });
    expect(updated.analysis).toEqual({ caption: "New cedar deck", serviceKey: service.key, stage: "after", quality: 3, focus: { x: 0.5, y: 0.5 }, hasPeople: false, pairId: null, tags: [] });

    const err = await rejection(updateAsset(updated, { analysis: { serviceKey: "no-such-service" } }));
    expect(err.status).toBe(422);
    expect((await updateAsset(updated, { analysis: { serviceKey: null } })).analysis?.serviceKey).toBeNull();
  });

  it("keeps before/after pairs symmetric and releases previous partners", async () => {
    const tenant = await createTenant("Pairing Co");
    const save = async () => workPhoto(await photo(), tenant.business.id);
    const [a, b, c] = [await save(), await save(), await save()];
    const pairOf = async (asset: Asset) => (await getAsset(asset.id))?.analysis?.pairId ?? null;

    await updateAsset(a, { analysis: { pairId: b.id, stage: "before" } });
    expect([await pairOf(a), await pairOf(b), await pairOf(c)]).toEqual([b.id, a.id, null]);

    // Re-pairing A with C frees B.
    await updateAsset((await getAsset(a.id)) as Asset, { analysis: { pairId: c.id } });
    expect([await pairOf(a), await pairOf(b), await pairOf(c)]).toEqual([c.id, null, a.id]);

    // Pairing B with C takes C away from A.
    await updateAsset((await getAsset(b.id)) as Asset, { analysis: { pairId: c.id } });
    expect([await pairOf(a), await pairOf(b), await pairOf(c)]).toEqual([null, c.id, b.id]);

    await updateAsset((await getAsset(b.id)) as Asset, { analysis: { pairId: null } });
    expect([await pairOf(a), await pairOf(b), await pairOf(c)]).toEqual([null, null, null]);
  });

  it("refuses to pair with itself, another business's photo or a non-photo", async () => {
    const tenant = await createTenant("Strict Pairing Co");
    const asset = await workPhoto(await photo(), tenant.business.id);
    const foreign = await workPhoto(await photo(), rival.business.id);
    const logo = await saveImageAsset({ businessId: tenant.business.id, kind: "logo", visibility: "public", data: await photo() });
    for (const pairId of [asset.id, foreign.id, logo.id, "ast_doesnotexist"]) {
      expect((await rejection(updateAsset(asset, { analysis: { pairId } }))).status).toBe(422);
    }
    expect((await getAsset(foreign.id))?.analysis).toBeNull();
    expect((await rejection(updateAsset(logo, { analysis: { caption: "x" } }))).status).toBe(422);
  });
});

describe("quote-form draft photos", () => {
  const draft = (label: string) => `draft-${label}-0123456789`;
  const draftPhoto = async (businessId: string, draftKey: string) => saveDraftPhoto({ businessId, draftKey, data: await photo(200, 150), originalName: "leak.jpg" });

  it("stores them private, unclaimed and counted under the draft key", async () => {
    const key = draft("count");
    const asset = await draftPhoto(acme.business.id, key);
    expect(asset).toMatchObject({ kind: "lead_photo", visibility: "private", draftKey: key, leadId: null });
    await draftPhoto(acme.business.id, key);
    expect(await countDraftPhotos(acme.business.id, key)).toBe(2);
    expect(await countDraftPhotos(rival.business.id, key)).toBe(0);
    expect(await countDraftPhotos(acme.business.id, draft("other"))).toBe(0);
  });

  it("claims only this business's unclaimed photos with the same draft key", async () => {
    const key = draft("claim");
    const mine = [await draftPhoto(acme.business.id, key), await draftPhoto(acme.business.id, key)];
    const otherDraft = await draftPhoto(acme.business.id, draft("someone-else"));
    const otherBusiness = await draftPhoto(rival.business.id, key);
    const alreadyClaimed = await saveImageAsset({ businessId: acme.business.id, kind: "lead_photo", visibility: "private", data: await photo(), draftKey: key, leadId: "led_earlier" });
    const workShot = await workPhoto(await photo());
    const unlisted = await draftPhoto(acme.business.id, key);

    const claimed = await claimDraftPhotos(acme.business.id, "led_new", key, [
      ...mine.map((a) => a.id),
      mine[0].id,
      otherDraft.id,
      otherBusiness.id,
      alreadyClaimed.id,
      workShot.id,
      "ast_missing",
    ]);
    expect(claimed.map((a) => a.id).sort()).toEqual(mine.map((a) => a.id).sort());
    expect(claimed.every((a) => a.leadId === "led_new")).toBe(true);

    expect((await getAsset(otherDraft.id))?.leadId).toBeNull();
    expect((await getAsset(otherBusiness.id))?.leadId).toBeNull();
    expect((await getAsset(alreadyClaimed.id))?.leadId).toBe("led_earlier");
    expect((await getAsset(workShot.id))?.leadId).toBeNull();
    // Uploaded under the key but not listed in the submission: stays unattached.
    expect((await getAsset(unlisted.id))?.leadId).toBeNull();

    // A second submission cannot take photos that already belong to a request.
    expect(await claimDraftPhotos(acme.business.id, "led_thief", key, mine.map((a) => a.id))).toEqual([]);
    expect(await claimDraftPhotos(acme.business.id, "led_new", key, [])).toEqual([]);
    expect((await listAssets(acme.business.id, ["lead_photo"], { leadId: "led_new" })).map((a) => a.id).sort()).toEqual(mine.map((a) => a.id).sort());
  });

  it("stops at the photo limit, also when uploads arrive in parallel", async () => {
    const key = draft("limit");
    const results = await Promise.allSettled(Array.from({ length: MAX_DRAFT_PHOTOS + 4 }, () => draftPhoto(acme.business.id, key)));
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(await countDraftPhotos(acme.business.id, key)).toBeLessThanOrEqual(MAX_DRAFT_PHOTOS);
    expect(rejected.length).toBeGreaterThanOrEqual(4);
    for (const r of rejected) expect((r.reason as HttpError).status).toBe(422);

    // Top up to the limit one at a time, then the next one is refused.
    while ((await countDraftPhotos(acme.business.id, key)) < MAX_DRAFT_PHOTOS) await draftPhoto(acme.business.id, key);
    const err = await rejection(draftPhoto(acme.business.id, key));
    expect(err.status).toBe(422);
    expect(err.message).toMatch(/up to 8 photos/);
    expect(await countDraftPhotos(acme.business.id, key)).toBe(MAX_DRAFT_PHOTOS);
  });
});
