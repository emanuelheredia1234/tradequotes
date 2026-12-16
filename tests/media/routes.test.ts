import sharp from "sharp";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { getBusiness } from "@/server/businesses/service";
import { resetRateLimits } from "@/server/security/rate-limit";
import { MAX_DRAFT_PHOTOS, assetPath, claimDraftPhotos, getAsset, listAssets, readAsset, saveImageAsset, saveRenderAsset } from "@/server/media/assets";
import { GET as serveGet, HEAD as serveHead } from "@/app/m/[id]/[file]/route";
import { POST as uploadAsset } from "@/app/api/app/assets/route";
import { DELETE as deleteAssetRoute, PATCH as patchAsset } from "@/app/api/app/assets/[id]/route";
import { POST as publicUpload } from "@/app/api/public/uploads/route";
import type { Asset } from "@/server/db/schema";
import { createTenant, createUser, errorOf, get, json, params, photo, upload, useLocalStorage, type Tenant } from "./helpers";

const MB = 1024 * 1024;
let cleanup: () => Promise<void>;
let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
  acme = await createTenant("Acme Roofing");
  rival = await createTenant("Rival Plumbing");
});

beforeEach(() => resetRateLimits());

afterAll(async () => {
  await closeDb();
  await cleanup();
});

function fileOf(asset: Asset, variant: "orig" | "thumb" = "orig"): string {
  return assetPath(asset, variant).split("/").pop() ?? "";
}

function serve(asset: Asset, opts: { variant?: "orig" | "thumb"; headers?: Record<string, string>; file?: string; head?: boolean } = {}): Promise<Response> {
  const file = opts.file ?? fileOf(asset, opts.variant);
  const req = get(`/m/${asset.id}/${file}`, opts.headers, opts.head ? "HEAD" : "GET");
  return (opts.head ? serveHead : serveGet)(req, params({ id: asset.id, file }));
}

const bytes = async (res: Response) => Buffer.from(await res.arrayBuffer());

describe("GET /m/[id]/[file]", () => {
  let publicPhoto: Asset;
  let privatePhoto: Asset;

  beforeAll(async () => {
    publicPhoto = await saveImageAsset({ businessId: acme.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    privatePhoto = await saveImageAsset({ businessId: acme.business.id, kind: "lead_photo", visibility: "private", data: await photo(), draftKey: "draft-serve-0123456789" });
  });

  it("serves a public asset to anyone, cacheable for good", async () => {
    const res = await serve(publicPhoto);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("content-disposition")).toBe('inline; filename="orig.jpg"');
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("etag")).toBe(`"${publicPhoto.sha256}"`);
    expect(res.headers.get("vary")).toBeNull();
    const body = await bytes(res);
    expect(body.equals((await readAsset(publicPhoto)) as Buffer)).toBe(true);
    expect(res.headers.get("content-length")).toBe(String(body.length));
  });

  it("serves the thumbnail under its own name and type", async () => {
    const res = await serve(publicPhoto, { variant: "thumb" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("etag")).toBe(`"${publicPhoto.sha256}-t"`);
    expect((await sharp(await bytes(res)).metadata()).format).toBe("webp");
  });

  it("answers 404 for unknown ids and for any file name the asset does not have", async () => {
    expect((await serveGet(get("/m/ast_unknown/orig.jpg"), params({ id: "ast_unknown", file: "orig.jpg" }))).status).toBe(404);
    expect((await serveGet(get("/m/bad%20id/orig.jpg"), params({ id: "bad id", file: "orig.jpg" }))).status).toBe(404);
    for (const file of ["orig.png", "orig", "thumb.jpg", "ORIG.JPG", "orig.jpg.exe", "..", `../${publicPhoto.id}/orig.jpg`, ""]) {
      expect((await serve(publicPhoto, { file })).status, file).toBe(404);
    }
  });

  it("hides a private asset from anonymous visitors and other accounts with 404, never 403", async () => {
    const stranger = await createUser();
    for (const headers of [undefined, { cookie: rival.cookie }, { cookie: stranger.cookie }, { cookie: "tq_session=" + "x".repeat(43) }]) {
      for (const variant of ["orig", "thumb"] as const) {
        const res = await serve(privatePhoto, { variant, headers });
        expect(res.status).toBe(404);
        expect((await bytes(res)).includes(Buffer.from([0xff, 0xd8, 0xff]))).toBe(false);
      }
      expect((await serve(privatePhoto, { headers, head: true })).status).toBe(404);
      // A conditional or ranged request must not get further than a plain one.
      expect((await serve(privatePhoto, { headers: { ...headers, "if-none-match": `"${privatePhoto.sha256}"` } })).status).toBe(404);
      expect((await serve(privatePhoto, { headers: { ...headers, range: "bytes=0-9" } })).status).toBe(404);
    }
  });

  it("serves a private asset to the business owner and to a platform admin, without shared caching", async () => {
    const admin = await createUser({ isAdmin: true });
    for (const cookie of [acme.cookie, admin.cookie]) {
      const res = await serve(privatePhoto, { headers: { cookie } });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
      expect(res.headers.get("vary")).toBe("Cookie");
      expect((await bytes(res)).equals((await readAsset(privatePhoto)) as Buffer)).toBe(true);
    }
  });

  it("answers HEAD with the headers and no body", async () => {
    const res = await serve(publicPhoto, { head: true });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe(String(publicPhoto.bytes));
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect((await bytes(res)).length).toBe(0);
  });

  it("answers 304 when the client already has the file", async () => {
    const etag = `"${publicPhoto.sha256}"`;
    for (const value of [etag, `W/${etag}`, `"something-else", ${etag}`, "*"]) {
      const res = await serve(publicPhoto, { headers: { "if-none-match": value } });
      expect(res.status).toBe(304);
      expect(res.headers.get("etag")).toBe(etag);
      expect((await bytes(res)).length).toBe(0);
    }
    expect((await serve(publicPhoto, { headers: { "if-none-match": '"stale"' } })).status).toBe(200);
  });

  describe("range requests", () => {
    let video: Asset;
    // Every byte differs from its neighbours, so a slice that is off by one cannot pass.
    const content = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7 + (i >> 8)) % 256));

    beforeAll(async () => {
      video = await saveRenderAsset({ businessId: acme.business.id, kind: "creative_video", data: content, mime: "video/mp4" });
    });

    const ranged = (range: string, extra: Record<string, string> = {}) => serve(video, { headers: { range, ...extra } });

    it("returns the first bytes", async () => {
      const res = await ranged("bytes=0-99");
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe("bytes 0-99/5000");
      expect(res.headers.get("content-length")).toBe("100");
      expect(res.headers.get("content-type")).toBe("video/mp4");
      expect(res.headers.get("accept-ranges")).toBe("bytes");
      expect((await bytes(res)).equals(content.subarray(0, 100))).toBe(true);
    });

    it("returns the two-byte probe Safari sends before playing", async () => {
      const res = await ranged("bytes=0-1");
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe("bytes 0-1/5000");
      expect((await bytes(res)).equals(content.subarray(0, 2))).toBe(true);
    });

    it("returns a middle slice and an open-ended tail", async () => {
      const middle = await ranged("bytes=1000-1999");
      expect(middle.headers.get("content-range")).toBe("bytes 1000-1999/5000");
      expect((await bytes(middle)).equals(content.subarray(1000, 2000))).toBe(true);

      const tail = await ranged("bytes=4900-");
      expect(tail.status).toBe(206);
      expect(tail.headers.get("content-range")).toBe("bytes 4900-4999/5000");
      expect((await bytes(tail)).equals(content.subarray(4900))).toBe(true);

      const whole = await ranged("bytes=0-");
      expect(whole.status).toBe(206);
      expect(whole.headers.get("content-range")).toBe("bytes 0-4999/5000");
      expect((await bytes(whole)).equals(content)).toBe(true);
    });

    it("returns a suffix range", async () => {
      const res = await ranged("bytes=-50");
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe("bytes 4950-4999/5000");
      expect((await bytes(res)).equals(content.subarray(4950))).toBe(true);

      const longer = await ranged("bytes=-999999");
      expect(longer.headers.get("content-range")).toBe("bytes 0-4999/5000");
    });

    it("clamps an end beyond the file", async () => {
      const res = await ranged("bytes=4990-9999");
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe("bytes 4990-4999/5000");
      expect((await bytes(res)).equals(content.subarray(4990))).toBe(true);
    });

    it("answers 416 with the file size when the range starts past the end", async () => {
      for (const range of ["bytes=5000-", "bytes=9000-9999", "bytes=-0"]) {
        const res = await ranged(range);
        expect(res.status, range).toBe(416);
        expect(res.headers.get("content-range")).toBe("bytes */5000");
        expect((await bytes(res)).length).toBe(0);
      }
    });

    it("serves the whole file for headers it does not understand", async () => {
      for (const range of ["bytes=abc-def", "items=0-5", "bytes=0-10,20-30", "bytes=500-100", "bytes=-"]) {
        const res = await ranged(range);
        expect(res.status, range).toBe(200);
        expect((await bytes(res)).length).toBe(5000);
      }
    });

    it("honours If-Range only for the current file", async () => {
      expect((await ranged("bytes=0-9", { "if-range": `"${video.sha256}"` })).status).toBe(206);
      const stale = await ranged("bytes=0-9", { "if-range": '"older-version"' });
      expect(stale.status).toBe(200);
      expect((await bytes(stale)).length).toBe(5000);
    });

    it("answers a ranged HEAD without a body", async () => {
      const res = await serve(video, { head: true, headers: { range: "bytes=0-99" } });
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe("bytes 0-99/5000");
      expect((await bytes(res)).length).toBe(0);
    });
  });
});

describe("POST /api/app/assets", () => {
  const post = (tenant: Tenant | null, fields: Record<string, string>, file: Parameters<typeof upload>[2], headers: Record<string, string> = {}) =>
    uploadAsset(upload("/api/app/assets", fields, file, { ...(tenant ? { cookie: tenant.cookie } : {}), ...headers }), params({}));

  // Nothing is ever stored for this tenant: every request made in its name below must be refused.
  let refused: Tenant;
  beforeAll(async () => {
    refused = await createTenant("Refused Uploads Co");
  });

  const analysisJobs = async (businessId: string) => {
    const db = await getDb();
    return (await db.select().from(schema.jobs).where(eq(schema.jobs.businessId, businessId))).filter((job) => job.type === "assets.analyze_photos");
  };

  it("requires a signed-in contractor and a same-origin request", async () => {
    const data = await photo();
    expect((await post(null, { kind: "work_photo" }, { data })).status).toBe(401);
    expect((await post(refused, { kind: "work_photo" }, { data }, { origin: "https://evil.example" })).status).toBe(403);
    expect(await listAssets(refused.business.id, ["work_photo"])).toHaveLength(0);
  });

  it("stores a public work photo and queues one delayed analysis job for a burst", async () => {
    const tenant = await createTenant("Burst Uploads Co");
    const started = Date.now();
    const first = await post(tenant, { kind: "work_photo" }, { data: await photo(3000, 2000), name: "kitchen.jpg" });
    expect(first.status).toBe(200);
    const { asset } = (await first.json()) as { asset: { id: string; kind: string; url: string; thumbUrl: string; width: number; height: number } };
    expect(asset).toEqual({ id: asset.id, kind: "work_photo", url: `/m/${asset.id}/orig.jpg`, thumbUrl: `/m/${asset.id}/thumb.webp`, width: 2560, height: 1707 });

    const row = (await getAsset(asset.id)) as Asset;
    expect(row).toMatchObject({ businessId: tenant.business.id, kind: "work_photo", visibility: "public", originalName: "kitchen.jpg", leadId: null, draftKey: null });
    // What the response points at is really fetchable by an anonymous visitor.
    expect((await serve(row)).status).toBe(200);

    expect((await post(tenant, { kind: "work_photo" }, { data: await photo() })).status).toBe(200);
    expect((await post(tenant, { kind: "work_photo" }, { data: await photo() })).status).toBe(200);
    expect(await listAssets(tenant.business.id, ["work_photo"])).toHaveLength(3);

    const jobs = await analysisJobs(tenant.business.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "queued", dedupeKey: `analyze:${tenant.business.id}`, payload: { businessId: tenant.business.id, assetIds: [] } });
    const delay = jobs[0].runAt.getTime() - started;
    expect(delay).toBeGreaterThan(4000);
    expect(delay).toBeLessThan(15_000);
    expect((await getBusiness(tenant.business.id))?.logoAssetId).toBeNull();
  });

  it("stores a logo, makes it the business logo and queues no analysis", async () => {
    const tenant = await createTenant("Logo Upload Co");
    const logo = await sharp({ create: { width: 400, height: 200, channels: 4, background: { r: 10, g: 60, b: 200, alpha: 0.5 } } }).png().toBuffer();
    const res = await post(tenant, { kind: "logo" }, { data: logo, name: "logo.png", type: "image/png" });
    expect(res.status).toBe(200);
    const { asset } = (await res.json()) as { asset: { id: string; kind: string; url: string } };
    expect(asset).toMatchObject({ kind: "logo", url: `/m/${asset.id}/orig.png` });
    expect((await getBusiness(tenant.business.id))?.logoAssetId).toBe(asset.id);
    expect((await getAsset(asset.id))?.visibility).toBe("public");
    expect(await analysisJobs(tenant.business.id)).toHaveLength(0);
  });

  it("rejects a missing file, an unknown kind and a non-multipart body with 400", async () => {
    const data = await photo();
    expect((await post(refused, { kind: "work_photo" }, null)).status).toBe(400);
    expect((await post(refused, {}, { data })).status).toBe(400);
    for (const kind of ["lead_photo", "creative_image", "site_image", "nonsense"]) {
      const res = await post(refused, { kind }, { data });
      expect(res.status, kind).toBe(400);
      expect((await errorOf(res)).fields).toHaveProperty("kind");
    }
    const asJson = new NextRequest("http://localhost:5000/api/app/assets", { method: "POST", headers: { cookie: refused.cookie, "content-type": "application/json" }, body: "{}" });
    expect((await uploadAsset(asJson, params({}))).status).toBe(400);
    expect(await listAssets(refused.business.id, ["work_photo", "logo"])).toHaveLength(0);
  });

  it("passes the decoder's message through for a file that is not an image", async () => {
    const res = await post(refused, { kind: "work_photo" }, { data: Buffer.from("just some text"), name: "notes.jpg" });
    expect(res.status).toBe(422);
    expect((await errorOf(res)).message).toMatch(/JPG or PNG/);
  });

  it("rejects files over 20 MB with 413", async () => {
    // One byte over: passes the body cap, caught on the file itself.
    const justOver = await post(refused, { kind: "work_photo" }, { data: Buffer.alloc(20 * MB + 1, 7) });
    expect(justOver.status).toBe(413);
    expect((await errorOf(justOver)).message).toMatch(/20 MB/);
    // Well over: cut off while the body streams in.
    expect((await post(refused, { kind: "work_photo" }, { data: Buffer.alloc(22 * MB, 7) })).status).toBe(413);
    // Declared too large: refused from the header alone.
    expect((await post(refused, { kind: "work_photo" }, { data: await photo() }, { "content-length": String(500 * MB) })).status).toBe(413);
    expect(await listAssets(refused.business.id, ["work_photo"])).toHaveLength(0);
  });
});

describe("PATCH and DELETE /api/app/assets/[id]", () => {
  const patch = (tenant: Tenant | null, id: string, body: unknown) =>
    patchAsset(json("PATCH", `/api/app/assets/${id}`, body, tenant ? { cookie: tenant.cookie } : {}), params({ id }));
  const remove = (tenant: Tenant | null, id: string) =>
    deleteAssetRoute(json("DELETE", `/api/app/assets/${id}`, undefined, tenant ? { cookie: tenant.cookie } : {}), params({ id }));
  const ownPhoto = async (tenant: Tenant) => saveImageAsset({ businessId: tenant.business.id, kind: "work_photo", visibility: "public", data: await photo() });

  it("updates sort, archive state and tags of the caller's own photo", async () => {
    const tenant = await createTenant("Patch Co");
    const [asset, partner] = [await ownPhoto(tenant), await ownPhoto(tenant)];
    const res = await patch(tenant, asset.id, { sort: 3, analysis: { stage: "before", caption: "  Old roof  ", pairId: partner.id } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { asset: Record<string, unknown> };
    expect(body.asset).toMatchObject({ id: asset.id, sort: 3, archived: false, url: `/m/${asset.id}/orig.jpg`, analysis: { stage: "before", caption: "Old roof", pairId: partner.id } });
    expect((await getAsset(partner.id))?.analysis?.pairId).toBe(asset.id);

    const archived = await patch(tenant, asset.id, { archived: true });
    expect(((await archived.json()) as { asset: { archived: boolean } }).asset.archived).toBe(true);
    expect((await listAssets(tenant.business.id, ["work_photo"])).map((a) => a.id)).toEqual([partner.id]);
  });

  it("rejects unknown fields and out-of-range values with 400", async () => {
    const asset = await ownPhoto(acme);
    for (const body of [{ visibility: "private" }, { businessId: rival.business.id }, { sort: -1 }, { sort: 1.5 }, { archived: "yes" }, { analysis: { stage: "glamour" } }, { analysis: { quality: 5 } }, { analysis: { caption: "x".repeat(301) } }]) {
      expect((await patch(acme, asset.id, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await getAsset(asset.id)).toMatchObject({ sort: 0, archivedAt: null, analysis: null, visibility: "public", businessId: acme.business.id });
  });

  it("rejects cross-tenant PATCH and DELETE with 404 and changes nothing", async () => {
    const asset = await ownPhoto(acme);
    const res = await patch(rival, asset.id, { sort: 9, archived: true, analysis: { caption: "hijacked" } });
    expect(res.status).toBe(404);
    expect((await remove(rival, asset.id)).status).toBe(404);
    // Indistinguishable from an id that does not exist.
    expect(await errorOf(res)).toEqual(await errorOf(await patch(rival, "ast_doesnotexist", { sort: 9 })));

    expect(await getAsset(asset.id)).toMatchObject({ sort: 0, archivedAt: null, analysis: null });
    expect(await readAsset(asset)).not.toBeNull();
  });

  it("cannot pair a photo with another business's photo", async () => {
    const [mine, theirs] = [await ownPhoto(acme), await ownPhoto(rival)];
    const res = await patch(acme, mine.id, { analysis: { pairId: theirs.id } });
    expect(res.status).toBe(422);
    expect((await getAsset(theirs.id))?.analysis).toBeNull();
    expect((await getAsset(mine.id))?.analysis).toBeNull();
  });

  it("requires a session", async () => {
    const asset = await ownPhoto(acme);
    expect((await patch(null, asset.id, { sort: 1 })).status).toBe(401);
    expect((await remove(null, asset.id)).status).toBe(401);
    expect(await getAsset(asset.id)).not.toBeNull();
  });

  it("deletes the caller's photo and its files", async () => {
    const asset = await ownPhoto(acme);
    const res = await remove(acme, asset.id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await getAsset(asset.id)).toBeNull();
    expect(await readAsset(asset)).toBeNull();
    expect((await serve(asset)).status).toBe(404);
    expect((await remove(acme, asset.id)).status).toBe(404);
  });

  it("clears the business logo when the logo is deleted", async () => {
    const tenant = await createTenant("Logo Delete Co");
    const uploaded = await uploadAsset(upload("/api/app/assets", { kind: "logo" }, { data: await photo() }, { cookie: tenant.cookie }), params({}));
    const { asset } = (await uploaded.json()) as { asset: { id: string } };
    expect((await getBusiness(tenant.business.id))?.logoAssetId).toBe(asset.id);
    expect((await remove(tenant, asset.id)).status).toBe(200);
    expect((await getBusiness(tenant.business.id))?.logoAssetId).toBeNull();
  });

  it("leaves customer photos and rendered ads alone", async () => {
    const leadPhoto = await saveImageAsset({ businessId: acme.business.id, kind: "lead_photo", visibility: "private", data: await photo(), leadId: "led_x" });
    const render = await saveRenderAsset({ businessId: acme.business.id, kind: "creative_image", data: await photo(), mime: "image/jpeg" });
    for (const asset of [leadPhoto, render]) {
      expect((await remove(acme, asset.id)).status).toBe(409);
      expect((await patch(acme, asset.id, { archived: true })).status).toBe(409);
      expect(await getAsset(asset.id)).toMatchObject({ archivedAt: null });
    }
  });
});

describe("POST /api/public/uploads", () => {
  const draftKey = (label: string) => `browser-${label}-0123456789abcdef`;
  const post = (fields: Record<string, string>, file: Parameters<typeof upload>[2], headers: Record<string, string> = {}) =>
    publicUpload(upload("/api/public/uploads", fields, file, headers), params({}));

  it("stores a private customer photo and answers with an inline preview", async () => {
    const key = draftKey("ok");
    const res = await post({ slug: acme.business.slug, draftKey: key }, { data: await photo(1600, 1200), name: "IMG_0042.jpg" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; thumbUrl: string };
    expect(Object.keys(body).sort()).toEqual(["id", "thumbUrl"]);
    expect(body.thumbUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(await sharp(Buffer.from(body.thumbUrl.split(",")[1], "base64")).metadata()).toMatchObject({ format: "jpeg", width: 240, height: 180 });

    const asset = (await getAsset(body.id)) as Asset;
    expect(asset).toMatchObject({ businessId: acme.business.id, kind: "lead_photo", visibility: "private", draftKey: key, leadId: null, originalName: "IMG_0042.jpg" });
    // The uploader cannot fetch it back; the contractor can.
    expect((await serve(asset)).status).toBe(404);
    expect((await serve(asset, { headers: { cookie: acme.cookie } })).status).toBe(200);
    // And it can be attached once the request is submitted.
    expect((await claimDraftPhotos(acme.business.id, "led_from_form", key, [body.id])).map((a) => a.id)).toEqual([body.id]);
  });

  it("needs no session and accepts requests from other origins (embedded form)", async () => {
    const res = await post({ slug: acme.business.slug, draftKey: draftKey("embed") }, { data: await photo() }, { origin: "https://contractor-site.example" });
    expect(res.status).toBe(200);
  });

  it("answers 404 for an unknown business and 400 for a bad draft key or missing file", async () => {
    const data = await photo();
    expect((await post({ slug: "no-such-business", draftKey: draftKey("x") }, { data })).status).toBe(404);
    expect((await post({ draftKey: draftKey("x") }, { data })).status).toBe(404);
    for (const bad of ["short", "has spaces in it 0123456789", "../../etc/passwd-0123456789", "x".repeat(65)]) {
      expect((await post({ slug: acme.business.slug, draftKey: bad }, { data })).status, bad).toBe(400);
    }
    expect((await post({ slug: acme.business.slug }, { data })).status).toBe(400);
    expect((await post({ slug: acme.business.slug, draftKey: draftKey("x") }, null)).status).toBe(400);
  });

  it("rejects files over 12 MB with 413 and non-images with 422", async () => {
    const key = draftKey("limits");
    const big = await post({ slug: acme.business.slug, draftKey: key }, { data: Buffer.alloc(12 * MB + 1, 3) });
    expect(big.status).toBe(413);
    expect((await errorOf(big)).message).toMatch(/12 MB/);
    expect((await post({ slug: acme.business.slug, draftKey: key }, { data: Buffer.alloc(14 * MB, 3) })).status).toBe(413);
    expect((await post({ slug: acme.business.slug, draftKey: key }, { data: Buffer.from("MZ\u0090 not a photo"), name: "holiday.jpg" })).status).toBe(422);
    expect(await listAssets(acme.business.id, ["lead_photo"])).not.toContainEqual(expect.objectContaining({ draftKey: key }));
  });

  it("allows at most 8 photos per draft key", async () => {
    const key = draftKey("eight");
    for (let i = 0; i < MAX_DRAFT_PHOTOS; i++) {
      expect((await post({ slug: rival.business.slug, draftKey: key }, { data: await photo(120, 90) })).status).toBe(200);
    }
    const ninth = await post({ slug: rival.business.slug, draftKey: key }, { data: await photo(120, 90) });
    expect(ninth.status).toBe(422);
    expect((await errorOf(ninth)).message).toMatch(/up to 8 photos/);
    expect((await listAssets(rival.business.id, ["lead_photo"])).filter((a) => a.draftKey === key)).toHaveLength(8);
    // Another draft is unaffected.
    expect((await post({ slug: rival.business.slug, draftKey: draftKey("fresh") }, { data: await photo(120, 90) })).status).toBe(200);
  });

  it("limits uploads to 40 per 10 minutes per IP", async () => {
    const attempt = (ip: string) => post({ slug: "no-such-business", draftKey: draftKey("rate") }, { data: Buffer.from("x") }, { "x-forwarded-for": ip });
    for (let i = 0; i < 40; i++) expect((await attempt("203.0.113.9")).status).toBe(404);
    const limited = await attempt("203.0.113.9");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await attempt("203.0.113.10")).status).toBe(404);
  });
});
