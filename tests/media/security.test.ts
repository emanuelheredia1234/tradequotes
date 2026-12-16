import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { getBusiness } from "@/server/businesses/service";
import { resetRateLimits } from "@/server/security/rate-limit";
import { storage } from "@/server/storage";
import {
  MAX_DRAFT_PHOTOS,
  assetPath,
  claimDraftPhotos,
  countDraftPhotos,
  getAsset,
  listAssets,
  purgeUnclaimedDraftPhotos,
  readAsset,
  saveDraftPhoto,
  saveImageAsset,
  saveRenderAsset,
  updateAsset,
} from "@/server/media/assets";
import { GET as serveGet, HEAD as serveHead } from "@/app/m/[id]/[file]/route";
import { POST as uploadAsset } from "@/app/api/app/assets/route";
import { DELETE as deleteAssetRoute, PATCH as patchAsset } from "@/app/api/app/assets/[id]/route";
import { POST as publicUpload } from "@/app/api/public/uploads/route";
import { newId } from "@/lib/ids";
import type { Asset } from "@/server/db/schema";
import { ORIGIN, createTenant, createUser, errorOf, get, json, params, photo, upload, useLocalStorage, type Tenant } from "./helpers";

const MB = 1024 * 1024;
let storageDir: string;
let cleanup: () => Promise<void>;
let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  ({ dir: storageDir, cleanup } = await useLocalStorage());
  acme = await createTenant("Acme Roofing");
  rival = await createTenant("Rival Plumbing");
});

beforeEach(() => resetRateLimits());

afterAll(async () => {
  await closeDb();
  await cleanup();
});

const bytes = async (res: Response) => Buffer.from(await res.arrayBuffer());
const fileOf = (asset: Asset, variant: "orig" | "thumb" = "orig") => assetPath(asset, variant).split("/").pop() ?? "";

function serveRaw(id: string, file: string, headers: Record<string, string> = {}, method: "GET" | "HEAD" = "GET"): Promise<Response> {
  const req = get(`/m/${encodeURIComponent(id)}/${encodeURIComponent(file)}`, headers, method);
  return (method === "HEAD" ? serveHead : serveGet)(req, params({ id, file }));
}

const serve = (asset: Asset, headers: Record<string, string> = {}, variant: "orig" | "thumb" = "orig", method: "GET" | "HEAD" = "GET") =>
  serveRaw(asset.id, fileOf(asset, variant), headers, method);

const draftKey = (label: string) => `attack-${label}-0123456789abcdef`;

const postPublic = (fields: Record<string, string>, file: Parameters<typeof upload>[2], headers: Record<string, string> = {}) =>
  publicUpload(upload("/api/public/uploads", fields, file, headers), params({}));

const postApp = (tenant: Tenant, fields: Record<string, string>, file: Parameters<typeof upload>[2], headers: Record<string, string> = {}) =>
  uploadAsset(upload("/api/app/assets", fields, file, { cookie: tenant.cookie, ...headers }), params({}));

/** Every file stored for a business, relative to its storage folder. */
async function storedFiles(businessId: string): Promise<string[]> {
  const root = path.join(storageDir, "b", businessId);
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isFile()).map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));
}

/** A row whose stored file is whatever the test says, as if another code path (or an old bug) had written it. */
async function plantAsset(businessId: string, fileName: string, data: Buffer, mime: string): Promise<Asset> {
  const id = newId("ast");
  const storageKey = `b/${businessId}/${id}/${fileName}`;
  await (await storage()).put(storageKey, data, mime);
  const db = await getDb();
  const [asset] = await db.insert(schema.assets).values({ id, businessId, kind: "site_image", visibility: "public", storageKey, mime, bytes: data.length }).returning();
  return asset;
}

const SCRIPT = "<script>alert(document.domain)</script>";
const HTML_PAGE = Buffer.from(`<!doctype html><html><body>${SCRIPT}</body></html>`);
const svgOf = (inner: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100">${inner}</svg>`);
const SVG_SCRIPT = svgOf(`<script>alert(document.domain)</script><rect width="100" height="100" fill="#ff0000" onload="alert(1)"/>`);

/** A photo carrying everything a phone or an editor may embed: EXIF with GPS, an XMP packet, a wide-gamut profile and a comment. */
async function taggedPhoto(): Promise<Buffer> {
  const base = await sharp({ create: { width: 900, height: 600, channels: 3, background: "#3a7d44" } })
    .jpeg({ quality: 92 })
    .withExif({
      IFD0: { Make: "LEAKY-MAKE", Model: "LEAKY-MODEL", Software: "LEAKY-SOFTWARE", Artist: "LEAKY-OWNER" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 2646/100", GPSLongitudeRef: "W", GPSLongitude: "0/1 7/1 3996/100" },
    })
    .withIccProfile("p3")
    .withXmp(`<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:creator="LEAKY-XMP"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`)
    .toBuffer();
  // A JPEG comment segment right after the SOI marker, as some cameras and tools write.
  const comment = Buffer.from("LEAKY-COMMENT 12 Home Street");
  const segment = Buffer.concat([Buffer.from([0xff, 0xfe, (comment.length + 2) >> 8, (comment.length + 2) & 0xff]), comment]);
  return Buffer.concat([base.subarray(0, 2), segment, base.subarray(2)]);
}

async function expectNoMetadata(file: Buffer): Promise<void> {
  const meta = await sharp(file).metadata();
  expect(meta.exif).toBeUndefined();
  expect(meta.xmp).toBeUndefined();
  expect(meta.iptc).toBeUndefined();
  expect(meta.icc).toBeUndefined();
  expect(meta.comments ?? []).toEqual([]);
  for (const marker of ["LEAKY", "Exif", "xpacket", "ICC_PROFILE", "Home Street", "http://ns.adobe.com"]) expect(file.includes(marker)).toBe(false);
}

// ───────────────────────────── media route ─────────────────────────────

describe("media route: addressing", () => {
  let photoAsset: Asset;
  let video: Asset;

  beforeAll(async () => {
    photoAsset = await saveImageAsset({ businessId: acme.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    video = await saveRenderAsset({ businessId: acme.business.id, kind: "creative_video", data: Buffer.from("not really a video"), mime: "video/mp4" });
  });

  it("answers 404 for every file name that is not exactly a stored variant", async () => {
    const odd = [
      "..",
      ".",
      "../orig.jpg",
      "..%2Forig.jpg",
      "%2e%2e/orig.jpg",
      "orig.jpg/",
      "/orig.jpg",
      "orig.jpg\u0000",
      "orig.jpg%00.html",
      "orig.jpg.html",
      "ORIG.JPG",
      "orig.jpeg",
      "orig",
      "orig.jpg ",
      "thumb.webp/../orig.jpg",
      `../${photoAsset.id}/orig.jpg`,
      `b/${acme.business.id}/${photoAsset.id}/orig.jpg`,
      "orig.jpg\r\nSet-Cookie: x=1",
      'orig.jpg"; filename="evil.html',
      "x".repeat(5000),
      "",
    ];
    for (const file of odd) {
      const res = await serveRaw(photoAsset.id, file);
      expect(res.status, JSON.stringify(file)).toBe(404);
    }
    // A render has no thumbnail: asking for one must not fall back to the original.
    expect((await serveRaw(video.id, "thumb.webp")).status).toBe(404);
    expect((await serveRaw(video.id, "orig.mp4")).status).toBe(200);
  });

  it("answers 404 for ids that could never have been issued", async () => {
    const odd = ["..", "../..", `${photoAsset.id}/..`, `${photoAsset.id}%00`, `${photoAsset.id} `, ` ${photoAsset.id}`, "ast_'; drop table assets;--", "%", "a".repeat(65), "", photoAsset.id.toUpperCase()];
    for (const id of odd) {
      const res = await serveRaw(id, "orig.jpg");
      expect(res.status, JSON.stringify(id)).toBe(404);
    }
    expect((await getAsset(photoAsset.id))?.id).toBe(photoAsset.id);
  });

  it("never lets a 'not found' answer be stored by a cache", async () => {
    // Otherwise a 404 given to an anonymous visitor could later be replayed to the owner.
    const res = await serveRaw("ast_doesnotexist", "orig.jpg");
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("media route: private assets", () => {
  let leadPhoto: Asset;
  let rivalPhoto: Asset;

  beforeAll(async () => {
    const res = await postPublic({ slug: acme.business.slug, draftKey: draftKey("private") }, { data: await photo(1200, 900) });
    leadPhoto = (await getAsset(((await res.json()) as { id: string }).id)) as Asset;
    rivalPhoto = await saveImageAsset({ businessId: rival.business.id, kind: "site_image", visibility: "private", data: await photo() });
  });

  it("gives an anonymous visitor nothing about a customer photo, whatever the request looks like", async () => {
    const attempts: Record<string, string>[] = [
      {},
      { range: "bytes=0-0" },
      { range: "bytes=-1" },
      { "if-none-match": `"${leadPhoto.sha256}"` },
      { "if-none-match": "*" },
      { "if-range": `"${leadPhoto.sha256}"`, range: "bytes=0-10" },
      { cookie: "tq_session=" },
      { cookie: "tq_session=not-a-session" },
      { authorization: "Bearer anything" },
    ];
    for (const headers of attempts) {
      for (const variant of ["orig", "thumb"] as const) {
        for (const method of ["GET", "HEAD"] as const) {
          const res = await serve(leadPhoto, headers, variant, method);
          expect(res.status, JSON.stringify({ headers, variant, method })).toBe(404);
          expect(res.headers.get("etag")).toBeNull();
          expect(res.headers.get("content-range")).toBeNull();
          expect(res.headers.get("cache-control")).toBe("no-store");
        }
      }
    }
  });

  it("answers exactly like an unknown id, so ids cannot be probed", async () => {
    const hidden = await serve(leadPhoto);
    const missing = await serveRaw("ast_00000000000000000000", "orig.jpg");
    expect(hidden.status).toBe(missing.status);
    expect(await hidden.text()).toBe(await missing.text());
    expect([...hidden.headers.keys()].sort()).toEqual([...missing.headers.keys()].sort());
  });

  it("hides another tenant's private asset from a signed-in contractor, and the reverse", async () => {
    for (const variant of ["orig", "thumb"] as const) {
      expect((await serve(rivalPhoto, { cookie: acme.cookie }, variant)).status).toBe(404);
      expect((await serve(leadPhoto, { cookie: rival.cookie }, variant)).status).toBe(404);
      expect((await serve(rivalPhoto, { cookie: rival.cookie }, variant)).status).toBe(200);
      expect((await serve(leadPhoto, { cookie: acme.cookie }, variant)).status).toBe(200);
    }
    // A conditional request must not confirm the content hash to the wrong account either.
    expect((await serve(rivalPhoto, { cookie: acme.cookie, "if-none-match": `"${rivalPhoto.sha256}"` })).status).toBe(404);
  });

  it("hides it from a signed-in user who has no business", async () => {
    const { cookie } = await createUser();
    expect((await serve(leadPhoto, { cookie })).status).toBe(404);
  });

  it("is never publicly cacheable and is revalidated on every use", async () => {
    const variants: Record<string, string>[] = [{ cookie: acme.cookie }, { cookie: acme.cookie, range: "bytes=0-9" }, { cookie: acme.cookie, "if-none-match": `"${leadPhoto.sha256}"` }];
    for (const headers of variants) {
      const res = await serve(leadPhoto, headers);
      expect([200, 206, 304]).toContain(res.status);
      const cache = res.headers.get("cache-control") ?? "";
      expect(cache).toBe("private, no-cache");
      expect(cache).not.toMatch(/public|immutable|s-maxage/);
      expect(res.headers.get("vary")).toBe("Cookie");
    }
  });

  it("stops serving a file from the moment the owner's session ends", async () => {
    const db = await getDb();
    const { user, cookie } = await createUser();
    const business = await getBusiness(acme.business.id);
    expect(business?.ownerUserId).not.toBe(user.id);
    expect((await serve(leadPhoto, { cookie })).status).toBe(404);

    const owner = await createTenant("Signed Out Co");
    const asset = await saveImageAsset({ businessId: owner.business.id, kind: "lead_photo", visibility: "private", data: await photo(), leadId: "led_x" });
    expect((await serve(asset, { cookie: owner.cookie })).status).toBe(200);
    await db.delete(schema.sessions).where(eq(schema.sessions.userId, owner.user.id));
    expect((await serve(asset, { cookie: owner.cookie })).status).toBe(404);
    expect((await serve(asset, { cookie: owner.cookie, "if-none-match": `"${asset.sha256}"` })).status).toBe(404);
  });
});

describe("media route: range requests", () => {
  let asset: Asset;
  let empty: Asset;
  const content = Buffer.from("0123456789abcdefghij");

  beforeAll(async () => {
    asset = await saveRenderAsset({ businessId: acme.business.id, kind: "creative_video", data: content, mime: "video/mp4" });
    empty = await plantAsset(acme.business.id, "orig.mp4", Buffer.alloc(0), "video/mp4");
  });

  const ranged = (range: string, extra: Record<string, string> = {}) => serve(asset, { range, ...extra });

  it("serves single-byte, suffix and open-ended ranges exactly", async () => {
    const cases: [string, string, string][] = [
      ["bytes=0-0", "0", "bytes 0-0/20"],
      ["bytes=19-19", "j", "bytes 19-19/20"],
      ["bytes=-1", "j", "bytes 19-19/20"],
      ["bytes=-5", "fghij", "bytes 15-19/20"],
      ["bytes=-20", content.toString(), "bytes 0-19/20"],
      ["bytes=-999999", content.toString(), "bytes 0-19/20"],
      ["bytes=5-", "56789abcdefghij", "bytes 5-19/20"],
      ["bytes=19-", "j", "bytes 19-19/20"],
      ["bytes=5-5000", "56789abcdefghij", "bytes 5-19/20"],
      ["bytes=0-99999999999999999999999999", content.toString(), "bytes 0-19/20"],
      ["  bytes=2-3  ", "23", "bytes 2-3/20"],
    ];
    for (const [header, body, contentRange] of cases) {
      const res = await ranged(header);
      expect(res.status, header).toBe(206);
      expect(res.headers.get("content-range"), header).toBe(contentRange);
      expect(res.headers.get("content-length"), header).toBe(String(body.length));
      expect((await bytes(res)).toString(), header).toBe(body);
    }
  });

  it("answers 416 when nothing of the file can satisfy the range", async () => {
    for (const header of ["bytes=20-", "bytes=20-25", "bytes=1000-2000", "bytes=-0", "bytes=99999999999999999999999999-"]) {
      const res = await ranged(header);
      expect(res.status, header).toBe(416);
      expect(res.headers.get("content-range"), header).toBe("bytes */20");
      expect((await bytes(res)).length, header).toBe(0);
    }
  });

  it("ignores malformed, reversed and multi-part ranges and serves the whole file once", async () => {
    const ignored = [
      "bytes=5-2",
      "bytes=0-0,5-6",
      "bytes=0-0, -1",
      "bytes=-",
      "bytes=",
      "bytes",
      "bytes=a-b",
      "bytes=0x0-0x5",
      "bytes=1e1-",
      "bytes=-1-",
      "bytes=--1",
      "bytes=+1-2",
      "bytes=1.5-3",
      "bytes= 1-2",
      "bytes=1 - 2",
      "items=0-1",
      "0-1",
      "bytes=0-0;bytes=1-1",
      "bytes=0-" + "9".repeat(400) + ",",
    ];
    for (const header of ignored) {
      const res = await ranged(header);
      expect(res.status, header).toBe(200);
      expect(res.headers.get("content-range"), header).toBeNull();
      expect(res.headers.get("content-length"), header).toBe("20");
      expect((await bytes(res)).equals(content), header).toBe(true);
    }
  });

  it("never reads outside the file, whatever the numbers", async () => {
    for (const header of ["bytes=0-0", "bytes=-1", "bytes=5-", "bytes=0-18446744073709551616", "bytes=-18446744073709551616", "bytes=9007199254740993-9007199254740995"]) {
      const res = await ranged(header);
      const body = await bytes(res);
      expect(body.length, header).toBeLessThanOrEqual(content.length);
      if (res.status === 206) expect(content.includes(body), header).toBe(true);
    }
  });

  it("handles ranges on an empty file", async () => {
    expect((await serve(empty)).status).toBe(200);
    for (const header of ["bytes=0-0", "bytes=0-", "bytes=-1"]) {
      const res = await serve(empty, { range: header });
      expect(res.status, header).toBe(416);
      expect(res.headers.get("content-range"), header).toBe("bytes */0");
    }
  });

  it("applies the same access check to ranges of a private file", async () => {
    const hidden = await saveRenderAsset({ businessId: acme.business.id, kind: "creative_video", data: content, mime: "video/mp4", visibility: "private" });
    expect((await serve(hidden, { range: "bytes=0-0" })).status).toBe(404);
    expect((await serve(hidden, { range: "bytes=99-" })).status).toBe(404);
    expect((await serve(hidden, { range: "bytes=0-0", cookie: rival.cookie })).status).toBe(404);
    const own = await serve(hidden, { range: "bytes=0-0", cookie: acme.cookie });
    expect(own.status).toBe(206);
    expect(own.headers.get("cache-control")).toBe("private, no-cache");
  });
});

describe("media route: content types", () => {
  const ACTIVE = /html|svg|xml|javascript|ecmascript|css|text\//i;

  it("never serves a stored file as a page or a script, even when one got into storage", async () => {
    const planted: [string, Buffer, string][] = [
      ["orig.svg", SVG_SCRIPT, "image/svg+xml"],
      ["orig.html", HTML_PAGE, "text/html"],
      ["orig.htm", HTML_PAGE, "text/html; charset=utf-8"],
      ["orig.xhtml", HTML_PAGE, "application/xhtml+xml"],
      ["orig.xml", SVG_SCRIPT, "text/xml"],
      ["orig.js", Buffer.from("alert(1)"), "text/javascript"],
      ["orig.json", Buffer.from("{}"), "application/json"],
      ["orig.ics", Buffer.from("BEGIN:VCALENDAR"), "text/calendar"],
      ["orig.pdf", Buffer.from("%PDF-1.4"), "application/pdf"],
      ["orig", HTML_PAGE, "text/html"],
    ];
    for (const [name, data, mime] of planted) {
      const asset = await plantAsset(acme.business.id, name, data, mime);
      const res = await serve(asset);
      expect(res.status, name).toBe(200);
      expect(res.headers.get("content-type"), name).toBe("application/octet-stream");
      expect(res.headers.get("content-disposition"), name).toMatch(/^attachment/);
      expect(res.headers.get("x-content-type-options"), name).toBe("nosniff");
    }
  });

  it("sends nosniff and a locked-down content policy with every file, including partial and conditional answers", async () => {
    const asset = await saveImageAsset({ businessId: acme.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    const responses = [
      await serve(asset),
      await serve(asset, {}, "thumb"),
      await serve(asset, { range: "bytes=0-0" }),
      await serve(asset, { range: "bytes=99999999-" }),
      await serve(asset, { "if-none-match": `"${asset.sha256}"` }),
      await serve(asset, {}, "orig", "HEAD"),
    ];
    expect(responses.map((res) => res.status)).toEqual([200, 200, 206, 416, 304, 200]);
    for (const res of responses) {
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(res.headers.get("content-type") ?? "").not.toMatch(ACTIVE);
    }
  });

  it("serves an uploaded 'photo' only ever as a re-encoded JPEG, PNG or WebP", async () => {
    const svgLogo = await postApp(acme, { kind: "logo" }, { data: SVG_SCRIPT, name: "logo.svg", type: "image/svg+xml" });
    expect(svgLogo.status).toBe(200);
    const { asset: summary } = (await svgLogo.json()) as { asset: { id: string; url: string; thumbUrl: string } };
    expect(summary.url.endsWith("/orig.png")).toBe(true);
    const asset = (await getAsset(summary.id)) as Asset;
    for (const variant of ["orig", "thumb"] as const) {
      const res = await serve(asset, {}, variant);
      expect(res.headers.get("content-type")).toBe(variant === "orig" ? "image/png" : "image/webp");
      const body = await bytes(res);
      expect(body.includes("script")).toBe(false);
      expect(body.includes("<svg")).toBe(false);
      expect(body.includes("onload")).toBe(false);
    }
    // The SVG name it was uploaded under is not addressable.
    expect((await serveRaw(asset.id, "orig.svg")).status).toBe(404);
    expect((await serveRaw(asset.id, "logo.svg")).status).toBe(404);
  });
});

// ───────────────────────────── upload content ─────────────────────────────

describe("uploads: hostile files", () => {
  it("refuses HTML and SVG sent as a photo, whatever name and type they claim", async () => {
    const before = await storedFiles(rival.business.id);
    const disguises: { data: Buffer; name: string; type: string }[] = [
      { data: HTML_PAGE, name: "photo.jpg", type: "image/jpeg" },
      { data: HTML_PAGE, name: "photo.html", type: "text/html" },
      { data: SVG_SCRIPT, name: "photo.jpg", type: "image/jpeg" },
      { data: SVG_SCRIPT, name: "photo.svg", type: "image/svg+xml" },
      { data: Buffer.concat([Buffer.from("GIF89a"), HTML_PAGE]), name: "photo.gif", type: "image/gif" },
      { data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), HTML_PAGE]), name: "photo.jpg", type: "image/jpeg" },
      { data: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), HTML_PAGE]), name: "photo.png", type: "image/png" },
      { data: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj"), name: "photo.jpg", type: "image/jpeg" },
      { data: Buffer.from("PK\u0003\u0004 zip archive"), name: "photo.jpg", type: "image/jpeg" },
    ];
    for (const file of disguises) {
      const asWork = await postApp(rival, { kind: "work_photo" }, file);
      expect(asWork.status, file.name).toBe(422);
      const asLead = await postPublic({ slug: rival.business.slug, draftKey: draftKey("hostile") }, file);
      expect(asLead.status, file.name).toBe(422);
    }
    // HTML is not a logo either; only a real SVG is drawn.
    expect((await postApp(rival, { kind: "logo" }, { data: HTML_PAGE, name: "logo.svg", type: "image/svg+xml" })).status).toBe(422);
    expect(await storedFiles(rival.business.id)).toEqual(before);
    expect(await countDraftPhotos(rival.business.id, draftKey("hostile"))).toBe(0);
  });

  it("drops everything but the pixels from a polyglot file", async () => {
    const clean = await photo(320, 240);
    const payload = Buffer.from(`\n${SCRIPT}\n<?php system($_GET["c"]); ?>\nPOLYGLOT-MARKER`);
    // Payload after the image data, and payload inside a JPEG comment segment.
    const trailing = Buffer.concat([clean, payload]);
    const segment = Buffer.concat([Buffer.from([0xff, 0xfe, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload]);
    const commented = Buffer.concat([clean.subarray(0, 2), segment, clean.subarray(2)]);
    const gif = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#123456" } }).gif().toBuffer();
    const gifTrailing = Buffer.concat([gif, payload]);

    let n = 0;
    for (const data of [trailing, commented, gifTrailing]) {
      const res = await postPublic({ slug: acme.business.slug, draftKey: draftKey(`polyglot${n++}`) }, { data, name: "x.html" });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { id: string; thumbUrl: string };
      const asset = (await getAsset(body.id)) as Asset;
      expect(asset.mime).toBe("image/jpeg");
      expect(asset.storageKey.endsWith("/orig.jpg")).toBe(true);
      const files = [(await readAsset(asset)) as Buffer, (await readAsset(asset, "thumb")) as Buffer, Buffer.from(body.thumbUrl.split(",")[1], "base64")];
      for (const file of files) {
        for (const marker of ["POLYGLOT-MARKER", "<script", "<?php"]) expect(file.includes(marker)).toBe(false);
      }
      expect((await sharp(files[0]).metadata()).format).toBe("jpeg");
    }
  });

  it("does not let an SVG logo pull in local files or network resources", async () => {
    const secret = path.join(storageDir, "secret.png");
    await fs.writeFile(secret, await sharp({ create: { width: 100, height: 100, channels: 3, background: "#ff0000" } }).png().toBuffer());
    const opaquePixels = async (inner: string) => {
      const asset = await saveImageAsset({ businessId: acme.business.id, kind: "logo", visibility: "public", data: svgOf(inner) });
      const { data } = await sharp((await readAsset(asset)) as Buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      let opaque = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) opaque += 1;
      return opaque;
    };
    // Control: an embedded picture is drawn, so an external one would be visible too if it were loaded.
    const embedded = `data:image/png;base64,${(await fs.readFile(secret)).toString("base64")}`;
    expect(await opaquePixels(`<image href="${embedded}" width="100" height="100"/>`)).toBeGreaterThan(0);
    expect(await opaquePixels(`<image href="file://${secret}" width="100" height="100"/>`)).toBe(0);
    expect(await opaquePixels(`<image xlink:href="${secret}" width="100" height="100"/>`)).toBe(0);
    expect(await opaquePixels(`<image href="${ORIGIN}/icon.png" width="100" height="100"/>`)).toBe(0);

    const entity = Buffer.from(`<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/hostname">]><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><text y="50">&xxe;</text></svg>`);
    expect((await postApp(acme, { kind: "logo" }, { data: entity, name: "logo.svg" })).status).toBe(422);

    let entities = `<!ENTITY a0 "aaaaaaaaaa">`;
    for (let i = 1; i < 12; i++) entities += `<!ENTITY a${i} "${`&a${i - 1};`.repeat(10)}">`;
    const laughs = Buffer.from(`<?xml version="1.0"?><!DOCTYPE svg [${entities}]><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><text y="50">&a11;</text></svg>`);
    const started = Date.now();
    expect((await postApp(acme, { kind: "logo" }, { data: laughs, name: "logo.svg" })).status).toBe(422);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("refuses pictures with enormous dimensions without decoding them", async () => {
    // 20000 x 20000 solid PNG: a few hundred kilobytes on the wire, 1.6 GB decoded.
    const png = await sharp({ create: { width: 20_000, height: 20_000, channels: 3, background: "#000000" }, limitInputPixels: false }).png({ compressionLevel: 9 }).toBuffer();
    expect(png.length).toBeLessThan(2 * MB);
    // A GIF that merely claims 65535 x 65535 in its header.
    const gif = Buffer.concat([
      Buffer.from("GIF89a"),
      Buffer.from([0xff, 0xff, 0xff, 0xff, 0x80, 0, 0, 0, 0, 0, 255, 255, 255, 0x2c, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0, 2, 2, 0x4c, 0x01, 0, 0x3b]),
    ]);
    const hugeSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="4000000" height="4000000"><rect width="100%" height="100%" fill="red"/></svg>`);

    const started = Date.now();
    const rssBefore = process.memoryUsage().rss;
    expect((await postPublic({ slug: acme.business.slug, draftKey: draftKey("bomb") }, { data: png })).status).toBe(413);
    expect((await postPublic({ slug: acme.business.slug, draftKey: draftKey("bomb") }, { data: gif })).status).toBe(413);
    expect((await postApp(acme, { kind: "work_photo" }, { data: png })).status).toBe(413);
    expect((await postApp(acme, { kind: "logo" }, { data: png })).status).toBe(413);
    expect((await postApp(acme, { kind: "logo" }, { data: hugeSvg, name: "logo.svg" })).status).toBe(413);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(process.memoryUsage().rss - rssBefore).toBeLessThan(400 * MB);
    expect(await countDraftPhotos(acme.business.id, draftKey("bomb"))).toBe(0);
  });

  it("stores extreme aspect ratios as a valid small picture", async () => {
    const sliver = await sharp({ create: { width: 30_000, height: 2, channels: 3, background: "#808080" } }).jpeg().toBuffer();
    const asset = await saveImageAsset({ businessId: acme.business.id, kind: "work_photo", visibility: "public", data: sliver });
    expect(asset.width).toBe(2560);
    expect(asset.height).toBeGreaterThanOrEqual(1);
    expect((await sharp((await readAsset(asset, "thumb")) as Buffer).metadata()).width).toBe(480);
  });

  it("keeps one still frame of an animated GIF and one page of a multi-page TIFF", async () => {
    const frame = (colour: string) => sharp({ create: { width: 80, height: 60, channels: 3, background: colour } }).png().toBuffer();
    const frames = await Promise.all(["#ff0000", "#00ff00", "#0000ff", "#ffff00"].map(frame));
    const animated = await sharp(frames, { join: { animated: true } }).gif({ delay: 100 }).toBuffer();
    expect((await sharp(animated).metadata()).pages).toBe(4);
    const pages = await sharp(frames, { join: { animated: true } }).tiff().toBuffer();
    expect((await sharp(pages).metadata()).pages).toBe(4);

    let n = 0;
    for (const data of [animated, pages]) {
      const res = await postPublic({ slug: acme.business.slug, draftKey: draftKey(`frames${n++}`) }, { data });
      expect(res.status).toBe(200);
      const asset = (await getAsset(((await res.json()) as { id: string }).id)) as Asset;
      const meta = await sharp((await readAsset(asset)) as Buffer).metadata();
      expect(meta).toMatchObject({ format: "jpeg", width: 80, height: 60 });
      expect(meta.pages ?? 1).toBe(1);
      expect(asset).toMatchObject({ mime: "image/jpeg", width: 80, height: 60 });
      // First frame is red.
      const { data: raw } = await sharp((await readAsset(asset)) as Buffer).raw().toBuffer({ resolveWithObject: true });
      expect(raw[0]).toBeGreaterThan(200);
      expect(raw[1]).toBeLessThan(60);
    }
  });

  it("removes EXIF, GPS, ICC, XMP and comments from the original, the thumbnail and the preview", async () => {
    const source = await taggedPhoto();
    const before = await sharp(source).metadata();
    expect(before.exif?.includes("LEAKY-MAKE")).toBe(true);
    expect(before.exif?.includes(Buffer.from([0x25, 0x88]))).toBe(true);
    expect(before.icc).toBeDefined();
    expect(before.xmp?.includes("LEAKY-XMP")).toBe(true);
    expect(source.includes("LEAKY-COMMENT")).toBe(true);

    const lead = await postPublic({ slug: acme.business.slug, draftKey: draftKey("exif") }, { data: source, name: "IMG_1.jpg" });
    expect(lead.status).toBe(200);
    const leadBody = (await lead.json()) as { id: string; thumbUrl: string };
    await expectNoMetadata(Buffer.from(leadBody.thumbUrl.split(",")[1], "base64"));

    const work = await postApp(acme, { kind: "work_photo" }, { data: source });
    const logo = await postApp(acme, { kind: "logo" }, { data: source });
    const ids = [leadBody.id, ((await work.json()) as { asset: { id: string } }).asset.id, ((await logo.json()) as { asset: { id: string } }).asset.id];
    for (const id of ids) {
      const asset = (await getAsset(id)) as Asset;
      for (const variant of ["orig", "thumb"] as const) {
        await expectNoMetadata((await readAsset(asset, variant)) as Buffer);
        // And what actually goes over the wire is that same clean file.
        const res = await serve(asset, { cookie: acme.cookie }, variant);
        await expectNoMetadata(await bytes(res));
      }
    }
  });

  it("removes metadata from PNG, WebP and TIFF sources too", async () => {
    const tagged = () =>
      sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 10, g: 120, b: 200, alpha: 0.5 } } })
        .withExif({ IFD0: { Make: "LEAKY-MAKE", Artist: "LEAKY-OWNER" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 2646/100" } })
        .withIccProfile("p3");
    for (const data of [await tagged().png().toBuffer(), await tagged().webp().toBuffer(), await tagged().tiff().toBuffer()]) {
      // libvips writes EXIF into PNG and WebP; its TIFF writer keeps only the profile.
      const source = await sharp(data).metadata();
      expect(source.icc).toBeDefined();
      if (source.format !== "tiff") expect(data.includes("LEAKY-MAKE")).toBe(true);
      for (const kind of ["work_photo", "logo"] as const) {
        const asset = await saveImageAsset({ businessId: rival.business.id, kind, visibility: "public", data });
        for (const variant of ["orig", "thumb"] as const) await expectNoMetadata((await readAsset(asset, variant)) as Buffer);
      }
    }
  });
});

// ───────────────────────────── upload requests ─────────────────────────────

/** A multipart body of roughly `fileBytes`, produced lazily so the test can see how much of it was actually read. */
function streamedUpload(pathname: string, fields: Record<string, string>, fileBytes: number, headers: Record<string, string> = {}): { req: NextRequest; pulled: () => number } {
  const boundary = "----attack" + "x".repeat(16);
  let head = "";
  for (const [name, value] of Object.entries(fields)) head += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  head += `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`;
  const tail = `\r\n--${boundary}--\r\n`;
  const chunk = new Uint8Array(256 * 1024).fill(0x41);
  let sent = 0;
  let stage: "head" | "file" | "tail" | "done" = "head";
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        let out: Uint8Array;
        if (stage === "head") {
          out = new TextEncoder().encode(head);
          stage = "file";
        } else if (stage === "file") {
          out = chunk;
          sent += chunk.length;
          if (sent >= fileBytes) stage = "tail";
        } else if (stage === "tail") {
          out = new TextEncoder().encode(tail);
          stage = "done";
        } else {
          controller.close();
          return;
        }
        pulled += out.length;
        controller.enqueue(out);
      },
    },
    { highWaterMark: 0 },
  );
  const req = new NextRequest(ORIGIN + pathname, {
    method: "POST",
    body,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}`, ...headers },
    duplex: "half",
  } as ConstructorParameters<typeof NextRequest>[1] & { duplex: "half" });
  return { req, pulled: () => pulled };
}

describe("uploads: request shape", () => {
  it("refuses a 30 MB body on both routes, by its declared length", async () => {
    const data = Buffer.alloc(30 * MB, 0x41);
    const pub = await postPublic({ slug: acme.business.slug, draftKey: draftKey("30mb") }, { data }, { "content-length": String(30 * MB) });
    expect(pub.status).toBe(413);
    expect((await errorOf(pub)).message).toContain("12 MB");
    const app = await postApp(acme, { kind: "work_photo" }, { data }, { "content-length": String(30 * MB) });
    expect(app.status).toBe(413);
    expect((await errorOf(app)).message).toContain("20 MB");
  });

  it("stops reading a 30 MB body that does not declare its length, or lies about it", async () => {
    for (const headers of [{}, { "content-length": "100" }, { "content-length": "-1" }, { "content-length": "abc" }] as Record<string, string>[]) {
      const pub = streamedUpload("/api/public/uploads", { slug: acme.business.slug, draftKey: draftKey("stream") }, 30 * MB, headers);
      expect((await publicUpload(pub.req, params({}))).status).toBe(413);
      // Reading stopped shortly after the 12 MB limit instead of buffering all 30 MB.
      expect(pub.pulled()).toBeLessThan(13 * MB);

      const app = streamedUpload("/api/app/assets", { kind: "work_photo" }, 30 * MB, { cookie: acme.cookie, ...headers });
      expect((await uploadAsset(app.req, params({}))).status).toBe(413);
      expect(app.pulled()).toBeLessThan(21 * MB);
    }
    expect(await countDraftPhotos(acme.business.id, draftKey("stream"))).toBe(0);
  });

  it("does not read the body of an upload that is not signed in", async () => {
    const anonymous = streamedUpload("/api/app/assets", { kind: "work_photo" }, 30 * MB);
    expect((await uploadAsset(anonymous.req, params({}))).status).toBe(401);
    expect(anonymous.pulled()).toBe(0);
    const crossSite = streamedUpload("/api/app/assets", { kind: "work_photo" }, 30 * MB, { cookie: acme.cookie, origin: "https://evil.example" });
    expect((await uploadAsset(crossSite.req, params({}))).status).toBe(403);
    expect(crossSite.pulled()).toBe(0);
  });

  it("refuses an oversized text field hiding the file size", async () => {
    // 13 MB of form fields with a tiny file: the whole body is what counts.
    const res = await postPublic({ slug: acme.business.slug, draftKey: draftKey("fat"), padding: "x".repeat(13 * MB) }, { data: await photo() });
    expect(res.status).toBe(413);
  });

  it("refuses zero-byte files with a clear answer", async () => {
    const pub = await postPublic({ slug: acme.business.slug, draftKey: draftKey("empty") }, { data: Buffer.alloc(0) });
    expect(pub.status).toBe(400);
    expect((await errorOf(pub)).message).toBe("Choose a file to upload.");
    expect((await postApp(acme, { kind: "work_photo" }, { data: Buffer.alloc(0) })).status).toBe(400);
    expect((await postApp(acme, { kind: "logo" }, { data: Buffer.alloc(0) })).status).toBe(400);
  });

  it("refuses requests with fields missing or of the wrong shape", async () => {
    const data = await photo();
    const key = draftKey("fields");
    const slug = acme.business.slug;
    const bad: [Record<string, string>, Parameters<typeof upload>[2], number][] = [
      [{}, { data }, 400],
      [{ slug }, { data }, 400],
      [{ draftKey: key }, { data }, 404],
      [{ slug, draftKey: key }, null, 400],
      [{ slug, draftKey: "short" }, { data }, 400],
      [{ slug, draftKey: "a".repeat(65) }, { data }, 400],
      [{ slug, draftKey: "../../../etc/passwd-0123" }, { data }, 400],
      [{ slug, draftKey: "has spaces in the key 123" }, { data }, 400],
      [{ slug, draftKey: `${key}\n` }, { data }, 400],
      [{ slug, draftKey: "%".repeat(20) }, { data }, 400],
      [{ slug: "", draftKey: key }, { data }, 404],
      [{ slug: "no-such-business", draftKey: key }, { data }, 404],
      [{ slug: slug.toUpperCase(), draftKey: key }, { data }, 404],
      [{ slug: `${slug}/../x`, draftKey: key }, { data }, 404],
      [{ slug: `${slug}'--`, draftKey: key }, { data }, 404],
      [{ slug: acme.business.id, draftKey: key }, { data }, 404],
      [{ slug: `${slug}\u0000`, draftKey: key }, { data }, 404],
    ];
    for (const [fields, file, status] of bad) {
      const res = await postPublic(fields, file);
      expect(res.status, JSON.stringify(fields)).toBe(status);
    }
    expect(await countDraftPhotos(acme.business.id, key)).toBe(0);

    // `file` sent as a text field instead of a file part.
    const form = new FormData();
    form.set("slug", slug);
    form.set("draftKey", key);
    form.set("file", "data:image/png;base64,AAAA");
    expect((await publicUpload(new NextRequest(`${ORIGIN}/api/public/uploads`, { method: "POST", body: form }), params({}))).status).toBe(400);

    // JSON, url-encoded and broken multipart bodies.
    for (const [type, body] of [
      ["application/json", JSON.stringify({ slug, draftKey: key, file: "x" })],
      ["application/x-www-form-urlencoded", `slug=${slug}&draftKey=${key}&file=x`],
      ["multipart/form-data; boundary=nope", "this is not multipart"],
      ["multipart/form-data", "--x\r\n\r\n--x--"],
    ] as const) {
      const res = await publicUpload(new NextRequest(`${ORIGIN}/api/public/uploads`, { method: "POST", body, headers: { "content-type": type } }), params({}));
      expect(res.status, type).toBe(400);
    }
  });

  it("accepts only work_photo and logo as the kind of a dashboard upload", async () => {
    const tenant = await createTenant("Kind Checks Co");
    const data = await photo();
    for (const kind of ["lead_photo", "site_image", "creative_image", "creative_video", "audio", "WORK_PHOTO", "work_photo ", "logo,work_photo", "", "__proto__", "constructor"]) {
      const res = await postApp(tenant, { kind }, { data });
      expect(res.status, kind).toBe(400);
      expect((await errorOf(res)).fields).toEqual({ kind: "Must be work_photo or logo." });
    }
    expect((await postApp(tenant, {}, { data })).status).toBe(400);
    // Extra fields cannot set where or how the file is stored.
    const res = await postApp(tenant, { kind: "work_photo", businessId: rival.business.id, visibility: "private", leadId: "led_1", draftKey: draftKey("smuggle"), id: "ast_chosen" }, { data });
    expect(res.status).toBe(200);
    const { asset: summary } = (await res.json()) as { asset: { id: string } };
    expect(await getAsset(summary.id)).toMatchObject({ businessId: tenant.business.id, visibility: "public", kind: "work_photo", leadId: null, draftKey: null });
    expect(summary.id).not.toBe("ast_chosen");
    expect(await storedFiles(tenant.business.id)).toHaveLength(2);
    expect((await getBusiness(tenant.business.id))?.logoAssetId).toBeNull();
  });

  it("stores a customer photo under the slug's business only, whatever else the form or the cookies say", async () => {
    const data = await photo();
    const res = await postPublic(
      { slug: acme.business.slug, draftKey: draftKey("fixed"), businessId: rival.business.id, kind: "work_photo", visibility: "public", leadId: "led_1" },
      { data },
      { cookie: rival.cookie, origin: "https://evil.example" },
    );
    expect(res.status).toBe(200);
    const asset = (await getAsset(((await res.json()) as { id: string }).id)) as Asset;
    expect(asset).toMatchObject({ businessId: acme.business.id, kind: "lead_photo", visibility: "private", leadId: null });
    expect((await listAssets(rival.business.id, ["lead_photo"])).some((row) => row.id === asset.id)).toBe(false);
  });

  it("keeps a hostile file name out of the stored key and never echoes it", async () => {
    const names = ["../../../../etc/passwd", "..\\..\\windows\\system32\\x.jpg", "a\u0000b.jpg", "<img src=x onerror=alert(1)>.jpg", "x".repeat(5000) + ".jpg", "evil.svg", "‮gpj.exe"];
    let n = 0;
    for (const name of names) {
      const res = await postPublic({ slug: acme.business.slug, draftKey: draftKey(`name${n++}`) }, { data: await photo(), name });
      expect(res.status, name).toBe(200);
      const text = await res.clone().text();
      expect(text.includes("passwd") || text.includes("onerror")).toBe(false);
      const asset = (await getAsset(((await res.json()) as { id: string }).id)) as Asset;
      expect(asset.storageKey).toBe(`b/${acme.business.id}/${asset.id}/orig.jpg`);
      expect(asset.thumbKey).toBe(`b/${acme.business.id}/${asset.id}/thumb.webp`);
      expect(asset.originalName ?? "").not.toMatch(/[\\/\u0000-\u001f‪-‮⁦-⁩]/);
      expect((asset.originalName ?? "").length).toBeLessThanOrEqual(200);
    }
  });
});

// ───────────────────────────── quote-form drafts ─────────────────────────────

describe("quote-form drafts", () => {
  it("never keeps more than the limit when many uploads race, and leaves no orphaned files", async () => {
    const tenant = await createTenant("Race Co");
    const key = draftKey("race");
    const photos = await Promise.all(Array.from({ length: 20 }, () => photo(200, 150)));
    const results = await Promise.all(photos.map((data) => postPublic({ slug: tenant.business.slug, draftKey: key }, { data })));
    const ok = results.filter((res) => res.status === 200);
    const refused = results.filter((res) => res.status !== 200);
    expect(ok).toHaveLength(MAX_DRAFT_PHOTOS);
    for (const res of refused) expect(res.status).toBe(422);
    expect(await countDraftPhotos(tenant.business.id, key)).toBe(MAX_DRAFT_PHOTOS);
    expect(await storedFiles(tenant.business.id)).toHaveLength(MAX_DRAFT_PHOTOS * 2);
    // The ids handed out are exactly the ones kept.
    const ids = await Promise.all(ok.map(async (res) => ((await res.json()) as { id: string }).id));
    const db = await getDb();
    const rows = await db.select({ id: schema.assets.id }).from(schema.assets).where(eq(schema.assets.businessId, tenant.business.id));
    expect(rows.map((row) => row.id).sort()).toEqual([...ids].sort());
    // Still full afterwards, and a refused upload leaves nothing behind.
    expect((await postPublic({ slug: tenant.business.slug, draftKey: key }, { data: await photo() })).status).toBe(422);
    expect(await storedFiles(tenant.business.id)).toHaveLength(MAX_DRAFT_PHOTOS * 2);
  });

  it("does not let racing copies of one picture slip past the limit or delete a kept photo", async () => {
    const tenant = await createTenant("Race Twins Co");
    const key = draftKey("twins");
    for (let i = 0; i < MAX_DRAFT_PHOTOS - 1; i++) await saveDraftPhoto({ businessId: tenant.business.id, draftKey: key, data: await photo() });
    const same = await photo();
    const results = await Promise.all(Array.from({ length: 6 }, () => postPublic({ slug: tenant.business.slug, draftKey: key }, { data: same })));
    const ids = new Set<string>();
    for (const res of results) if (res.status === 200) ids.add(((await res.json()) as { id: string }).id);
    expect(await countDraftPhotos(tenant.business.id, key)).toBeLessThanOrEqual(MAX_DRAFT_PHOTOS);
    // Every id the customer was given still exists and has its files.
    for (const id of ids) {
      const asset = await getAsset(id);
      expect(asset).not.toBeNull();
      expect(await readAsset(asset as Asset)).not.toBeNull();
    }
    expect(await storedFiles(tenant.business.id)).toHaveLength((await countDraftPhotos(tenant.business.id, key)) * 2);
  });

  it("gives a guessed draft key no view of the photos already uploaded under it", async () => {
    const key = draftKey("victim");
    const victim = await postPublic({ slug: acme.business.slug, draftKey: key }, { data: await photo(800, 600) });
    const victimId = ((await victim.json()) as { id: string }).id;

    // The attacker knows the key and uploads their own picture into the same draft.
    const res = await postPublic({ slug: acme.business.slug, draftKey: key }, { data: await photo(800, 600) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["id", "thumbUrl"]);
    expect(body.id).not.toBe(victimId);
    expect(JSON.stringify(body).includes(victimId)).toBe(false);
    // Nothing is readable through the media route with only the id.
    const victimAsset = (await getAsset(victimId)) as Asset;
    expect((await serve(victimAsset)).status).toBe(404);
    expect((await serve(victimAsset, {}, "thumb")).status).toBe(404);
  });

  it("attaches photos only with the right business, the right draft key and the right ids", async () => {
    const key = draftKey("claim");
    const mine = await saveDraftPhoto({ businessId: acme.business.id, draftKey: key, data: await photo() });
    const otherDraft = await saveDraftPhoto({ businessId: acme.business.id, draftKey: draftKey("claim-other"), data: await photo() });
    const library = await saveImageAsset({ businessId: acme.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    const siteImage = await saveImageAsset({ businessId: acme.business.id, kind: "site_image", visibility: "private", data: await photo() });
    const foreign = await saveDraftPhoto({ businessId: rival.business.id, draftKey: key, data: await photo() });
    const everything = [mine.id, otherDraft.id, library.id, siteImage.id, foreign.id];

    // Wrong key, wrong business, empty key: nothing moves.
    expect(await claimDraftPhotos(acme.business.id, "led_attacker", draftKey("claim-guess"), everything)).toEqual([]);
    expect(await claimDraftPhotos(rival.business.id, "led_attacker", draftKey("claim-other"), everything)).toEqual([]);
    expect(await claimDraftPhotos(acme.business.id, "led_attacker", "", everything)).toEqual([]);
    for (const id of everything) expect((await getAsset(id))?.leadId ?? null).toBeNull();

    // The right key takes only its own photos, even when every id is listed.
    expect((await claimDraftPhotos(acme.business.id, "led_owner", key, everything)).map((a) => a.id)).toEqual([mine.id]);
    expect(await getAsset(library.id)).toMatchObject({ leadId: null, kind: "work_photo", visibility: "public" });
    expect((await getAsset(foreign.id))?.leadId ?? null).toBeNull();
    // A claimed photo cannot be moved to a second request.
    expect(await claimDraftPhotos(acme.business.id, "led_thief", key, [mine.id])).toEqual([]);
    expect((await getAsset(mine.id))?.leadId).toBe("led_owner");
  });

  it("never attaches more than the limit, even when more rows carry the key", async () => {
    const tenant = await createTenant("Claim Cap Co");
    const key = draftKey("claimcap");
    const ids: string[] = [];
    // Rows written directly, as a lost race between two app instances could leave them.
    for (let i = 0; i < MAX_DRAFT_PHOTOS + 3; i++) {
      ids.push((await saveImageAsset({ businessId: tenant.business.id, kind: "lead_photo", visibility: "private", data: await photo(), draftKey: key })).id);
    }
    const claimed = await claimDraftPhotos(tenant.business.id, "led_cap", key, ids);
    expect(claimed).toHaveLength(MAX_DRAFT_PHOTOS);
    expect(claimed.map((a) => a.id)).toEqual(ids.slice(0, MAX_DRAFT_PHOTOS));
    // A second submit with the same key cannot top the request up past the limit.
    expect(await claimDraftPhotos(tenant.business.id, "led_cap", key, ids)).toEqual([]);
  });

  it("removes photos of abandoned drafts, files included, and nothing else", async () => {
    const tenant = await createTenant("Abandoned Drafts Co");
    const db = await getDb();
    const old = new Date(Date.now() - 3 * 24 * 3600_000);
    const age = (asset: Asset) => db.update(schema.assets).set({ createdAt: old }).where(eq(schema.assets.id, asset.id));

    const abandoned = await saveDraftPhoto({ businessId: tenant.business.id, draftKey: draftKey("gone"), data: await photo() });
    const claimed = await saveDraftPhoto({ businessId: tenant.business.id, draftKey: draftKey("kept"), data: await photo() });
    await claimDraftPhotos(tenant.business.id, "led_real", draftKey("kept"), [claimed.id]);
    const fresh = await saveDraftPhoto({ businessId: tenant.business.id, draftKey: draftKey("fresh"), data: await photo() });
    const afterSubmit = await saveImageAsset({ businessId: tenant.business.id, kind: "lead_photo", visibility: "private", data: await photo(), leadId: "led_real" });
    const library = await saveImageAsset({ businessId: tenant.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    for (const asset of [abandoned, claimed, afterSubmit, library]) await age(asset);

    const cutoff = new Date(Date.now() - 24 * 3600_000);
    expect(await purgeUnclaimedDraftPhotos(cutoff, 100)).toBe(1);
    expect(await getAsset(abandoned.id)).toBeNull();
    for (const kept of [claimed, fresh, afterSubmit, library]) expect(await getAsset(kept.id)).not.toBeNull();
    expect(await storedFiles(tenant.business.id)).toHaveLength(4 * 2);
    expect(await purgeUnclaimedDraftPhotos(cutoff, 100)).toBe(0);
  });
});

// ───────────────────────────── duplicates ─────────────────────────────

describe("duplicate detection", () => {
  it("never hands one business another business's asset for the same picture", async () => {
    const data = await photo();
    const first = await postApp(acme, { kind: "work_photo" }, { data });
    const second = await postApp(rival, { kind: "work_photo" }, { data });
    const a = ((await first.json()) as { asset: { id: string } }).asset.id;
    const b = ((await second.json()) as { asset: { id: string } }).asset.id;
    expect(a).not.toBe(b);
    expect((await getAsset(a))?.businessId).toBe(acme.business.id);
    expect((await getAsset(b))?.businessId).toBe(rival.business.id);
    expect((await getAsset(b))?.storageKey.startsWith(`b/${rival.business.id}/`)).toBe(true);
    // Deleting one copy leaves the other business's file intact.
    await deleteAssetRoute(json("DELETE", `/api/app/assets/${a}`, undefined, { cookie: acme.cookie }), params({ id: a }));
    expect(await readAsset((await getAsset(b)) as Asset)).not.toBeNull();
  });

  it("never answers an anonymous upload with an existing library, private or other customer's asset", async () => {
    const data = await photo();
    const work = await saveImageAsset({ businessId: acme.business.id, kind: "work_photo", visibility: "public", data });
    const site = await saveImageAsset({ businessId: acme.business.id, kind: "site_image", visibility: "private", data });
    const claimedElsewhere = await saveImageAsset({ businessId: acme.business.id, kind: "lead_photo", visibility: "private", data, leadId: "led_someone" });
    const otherDraft = await postPublic({ slug: acme.business.slug, draftKey: draftKey("dedupe-a") }, { data });
    const otherDraftId = ((await otherDraft.json()) as { id: string }).id;

    const res = await postPublic({ slug: acme.business.slug, draftKey: draftKey("dedupe-b") }, { data });
    const id = ((await res.json()) as { id: string }).id;
    expect([work.id, site.id, claimedElsewhere.id, otherDraftId]).not.toContain(id);
    expect(await getAsset(id)).toMatchObject({ kind: "lead_photo", visibility: "private", draftKey: draftKey("dedupe-b"), leadId: null });
    // The same picture again in the same draft is the same photo, not a second one.
    const again = await postPublic({ slug: acme.business.slug, draftKey: draftKey("dedupe-b") }, { data });
    expect(((await again.json()) as { id: string }).id).toBe(id);
    expect(await countDraftPhotos(acme.business.id, draftKey("dedupe-b"))).toBe(1);
  });

  it("does not turn a private copy public, or a public one private, through a duplicate upload", async () => {
    const data = await photo();
    const hidden = await saveImageAsset({ businessId: acme.business.id, kind: "work_photo", visibility: "private", data });
    const res = await postApp(acme, { kind: "work_photo" }, { data });
    const id = ((await res.json()) as { asset: { id: string } }).asset.id;
    expect(id).not.toBe(hidden.id);
    expect((await getAsset(hidden.id))?.visibility).toBe("private");
    expect((await serve(hidden)).status).toBe(404);
  });
});

// ───────────────────────────── delete ─────────────────────────────

describe("DELETE /api/app/assets/[id]", () => {
  const del = (tenant: Tenant, id: string, headers: Record<string, string> = {}) =>
    deleteAssetRoute(json("DELETE", `/api/app/assets/${id}`, undefined, { cookie: tenant.cookie, ...headers }), params({ id }));

  it("leaves no stored object behind and the address stops working", async () => {
    const tenant = await createTenant("Tidy Co");
    const up = await postApp(tenant, { kind: "work_photo" }, { data: await photo(1000, 800) });
    const logo = await postApp(tenant, { kind: "logo" }, { data: await photo(300, 300) });
    const ids = [((await up.json()) as { asset: { id: string } }).asset.id, ((await logo.json()) as { asset: { id: string } }).asset.id];
    expect(await storedFiles(tenant.business.id)).toHaveLength(4);
    const assets = (await Promise.all(ids.map((id) => getAsset(id)))) as Asset[];

    for (const id of ids) expect((await del(tenant, id)).status).toBe(200);
    expect(await storedFiles(tenant.business.id)).toEqual([]);
    for (const asset of assets) {
      expect((await serve(asset)).status).toBe(404);
      expect((await serve(asset, { cookie: tenant.cookie }, "thumb")).status).toBe(404);
    }
    expect((await getBusiness(tenant.business.id))?.logoAssetId).toBeNull();
    // Deleting again is a plain 404, not an error.
    expect((await del(tenant, ids[0])).status).toBe(404);
  });

  it("does not leave the other half of a before/after pair pointing at a deleted photo", async () => {
    const tenant = await createTenant("Pairs Co");
    const before = await saveImageAsset({ businessId: tenant.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    const after = await saveImageAsset({ businessId: tenant.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    await updateAsset(before, { analysis: { stage: "before", pairId: after.id } });
    expect((await getAsset(after.id))?.analysis?.pairId).toBe(before.id);

    expect((await del(tenant, before.id)).status).toBe(200);
    expect((await getAsset(after.id))?.analysis?.pairId).toBeNull();
  });

  it("cannot be aimed at another tenant's files, customer photos or odd ids", async () => {
    const theirs = await saveImageAsset({ businessId: rival.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    const lead = await saveDraftPhoto({ businessId: acme.business.id, draftKey: draftKey("del"), data: await photo() });
    const filesBefore = [await storedFiles(rival.business.id), await storedFiles(acme.business.id)];
    expect((await del(acme, theirs.id)).status).toBe(404);
    expect((await del(acme, lead.id)).status).toBe(409);
    for (const id of ["..", `../${theirs.id}`, `${theirs.id}/orig.jpg`, "%", "", "*", "ast_%"]) expect((await del(acme, id)).status, id).toBe(404);
    expect([await storedFiles(rival.business.id), await storedFiles(acme.business.id)]).toEqual(filesBefore);
    expect(await getAsset(theirs.id)).not.toBeNull();
    expect(await getAsset(lead.id)).not.toBeNull();
  });
});

// ───────────────────────────── patch ─────────────────────────────

describe("PATCH /api/app/assets/[id]", () => {
  const patch = (tenant: Tenant, id: string, body: unknown, headers: Record<string, string> = {}) =>
    patchAsset(json("PATCH", `/api/app/assets/${id}`, body, { cookie: tenant.cookie, ...headers }), params({ id }));

  it("cannot change ownership, visibility, kind, lead, storage or any other column", async () => {
    const asset = await saveImageAsset({ businessId: acme.business.id, kind: "site_image", visibility: "private", data: await photo() });
    const smuggled: Record<string, unknown>[] = [
      { businessId: rival.business.id },
      { business_id: rival.business.id },
      { visibility: "public" },
      { kind: "logo" },
      { leadId: "led_1" },
      { draftKey: draftKey("patch") },
      { storageKey: "b/other/ast_x/orig.jpg" },
      { thumbKey: "b/other/ast_x/thumb.webp" },
      { mime: "text/html" },
      { id: "ast_other" },
      { sha256: "0".repeat(64) },
      { originalName: "x.html" },
      { archivedAt: null },
      { createdAt: "2020-01-01T00:00:00Z" },
      { bytes: 1, width: 1, height: 1 },
      { sort: 1, visibility: "public" },
      { analysis: { stage: "after", visibility: "public" } },
      { analysis: { quality: 5 } },
      { analysis: { tags: ["x"] } },
      { analysis: { focus: { x: 0, y: 0 } } },
      { analysis: { hasPeople: true } },
      { __proto__: { visibility: "public" }, visibility: "public" },
      { constructor: { prototype: { visibility: "public" } } },
    ];
    for (const body of smuggled) {
      const res = await patch(acme, asset.id, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    // A raw JSON body with a literal __proto__ key.
    const raw = new NextRequest(`${ORIGIN}/api/app/assets/${asset.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: acme.cookie },
      body: `{"sort": 3, "__proto__": {"visibility": "public", "businessId": "${rival.business.id}"}}`,
    });
    const protoRes = await patchAsset(raw, params({ id: asset.id }));
    expect([200, 400]).toContain(protoRes.status);

    const after = (await getAsset(asset.id)) as Asset;
    expect(after).toMatchObject({
      businessId: acme.business.id,
      visibility: "private",
      kind: "site_image",
      leadId: null,
      draftKey: null,
      storageKey: asset.storageKey,
      thumbKey: asset.thumbKey,
      mime: "image/jpeg",
      sha256: asset.sha256,
      originalName: null,
      archivedAt: null,
    });
    expect(after.createdAt.getTime()).toBe(asset.createdAt.getTime());
    expect((await serve(after)).status).toBe(404);
  });

  it("answers with the asset's public fields only", async () => {
    const asset = await saveImageAsset({ businessId: acme.business.id, kind: "work_photo", visibility: "public", data: await photo(), originalName: "client-address.jpg" });
    const res = await patch(acme, asset.id, { sort: 2 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { asset: Record<string, unknown> };
    expect(Object.keys(body.asset).sort()).toEqual(["analysis", "archived", "height", "id", "kind", "sort", "thumbUrl", "url", "width"]);
    expect(JSON.stringify(body)).not.toMatch(/storageKey|sha256|client-address|businessId/);
  });

  it("cannot tag, archive or pair customer photos and rendered ads, or reach another tenant through pairId or serviceKey", async () => {
    const lead = await saveDraftPhoto({ businessId: acme.business.id, draftKey: draftKey("patchlead"), data: await photo() });
    const render = await saveRenderAsset({ businessId: acme.business.id, kind: "creative_image", data: await photo(), mime: "image/jpeg" });
    expect((await patch(acme, lead.id, { archived: true })).status).toBe(409);
    expect((await patch(acme, render.id, { sort: 1 })).status).toBe(409);
    expect((await getAsset(lead.id))?.archivedAt).toBeNull();

    const mine = await saveImageAsset({ businessId: acme.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    const theirs = await saveImageAsset({ businessId: rival.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    expect((await patch(acme, mine.id, { analysis: { pairId: theirs.id } })).status).toBe(422);
    expect((await patch(acme, mine.id, { analysis: { pairId: lead.id } })).status).toBe(422);
    expect((await patch(acme, mine.id, { analysis: { pairId: render.id } })).status).toBe(422);
    expect((await getAsset(theirs.id))?.analysis ?? null).toBeNull();
    expect((await getAsset(lead.id))?.analysis ?? null).toBeNull();

    const db = await getDb();
    await db.insert(schema.services).values({ id: newId("svc"), businessId: rival.business.id, key: "rival-only-service", name: "Rival only", priceLowCents: 1000, priceHighCents: 2000 });
    expect((await patch(acme, mine.id, { analysis: { serviceKey: "rival-only-service" } })).status).toBe(422);
    expect((await patch(rival, mine.id, { sort: 5 })).status).toBe(404);
    expect((await getAsset(mine.id))?.sort).toBe(0);
  });
});

// ───────────────────────────── CSRF ─────────────────────────────

describe("cross-site requests", () => {
  const CROSS: Record<string, string>[] = [
    { origin: "https://evil.example" },
    { origin: "http://localhost:5001" },
    { origin: "https://localhost:5000.evil.example" },
    { origin: "http://evil.example", "x-forwarded-host": "localhost:5000" },
    { origin: "null" },
    { origin: "" + "javascript:alert(1)" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
  ];

  it("rejects cross-site upload, PATCH and DELETE on the dashboard routes although the session cookie is sent", async () => {
    const tenant = await createTenant("CSRF Target Co");
    const asset = await saveImageAsset({ businessId: tenant.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    const data = await photo();

    for (const headers of CROSS) {
      const label = JSON.stringify(headers);
      const up = await postApp(tenant, { kind: "logo" }, { data }, headers);
      expect(up.status, label).toBe(403);
      const patched = await patchAsset(json("PATCH", `/api/app/assets/${asset.id}`, { archived: true }, { cookie: tenant.cookie, ...headers }), params({ id: asset.id }));
      expect(patched.status, label).toBe(403);
      const deleted = await deleteAssetRoute(json("DELETE", `/api/app/assets/${asset.id}`, undefined, { cookie: tenant.cookie, ...headers }), params({ id: asset.id }));
      expect(deleted.status, label).toBe(403);
    }
    expect(await getAsset(asset.id)).toMatchObject({ archivedAt: null });
    expect(await listAssets(tenant.business.id, ["work_photo", "logo"])).toHaveLength(1);
    expect((await getBusiness(tenant.business.id))?.logoAssetId).toBeNull();
    expect(await storedFiles(tenant.business.id)).toHaveLength(2);

    // The same requests from the app's own pages go through.
    const own = { origin: ORIGIN, "sec-fetch-site": "same-origin" };
    expect((await postApp(tenant, { kind: "logo" }, { data }, own)).status).toBe(200);
    expect((await deleteAssetRoute(json("DELETE", `/api/app/assets/${asset.id}`, undefined, { cookie: tenant.cookie, ...own }), params({ id: asset.id }))).status).toBe(200);
  });

  it("does not accept a simple cross-site form post as a JSON PATCH", async () => {
    const asset = await saveImageAsset({ businessId: acme.business.id, kind: "work_photo", visibility: "public", data: await photo() });
    // text/plain is what an auto-submitting HTML form can send without a preflight.
    const req = new NextRequest(`${ORIGIN}/api/app/assets/${asset.id}`, {
      method: "PATCH",
      headers: { "content-type": "text/plain", cookie: acme.cookie, origin: "https://evil.example" },
      body: JSON.stringify({ archived: true }),
    });
    expect((await patchAsset(req, params({ id: asset.id }))).status).toBe(403);
    expect((await getAsset(asset.id))?.archivedAt).toBeNull();
  });

  it("the public upload route works the same with no cookie, a stranger's cookie or a broken one", async () => {
    const cookies = [undefined, rival.cookie, acme.cookie, "tq_session=garbage", "a=b; c=d"];
    let n = 0;
    for (const cookie of cookies) {
      const key = draftKey(`cookie${n++}`);
      const res = await postPublic({ slug: acme.business.slug, draftKey: key }, { data: await photo() }, { origin: "https://contractor-site.example", "sec-fetch-site": "cross-site", ...(cookie ? { cookie } : {}) });
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toBeNull();
      const asset = (await getAsset(((await res.json()) as { id: string }).id)) as Asset;
      expect(asset).toMatchObject({ businessId: acme.business.id, kind: "lead_photo", visibility: "private", draftKey: key });
    }
  });
});
