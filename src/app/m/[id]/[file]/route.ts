import type { NextRequest } from "next/server";
import { isAdmin } from "@/server/auth/current";
import { SESSION_COOKIE, findSessionUser } from "@/server/auth/session";
import { getBusiness } from "@/server/businesses/service";
import type { Asset } from "@/server/db/schema";
import { notFound } from "@/server/http/errors";
import { publicRoute } from "@/server/http/route";
import { getAsset, variantForFile, variantKey } from "@/server/media/assets";
import { storage } from "@/server/storage";

export const dynamic = "force-dynamic";

type MediaParams = { id: string; file: string };

/**
 * Types a browser can only display, never run. Anything else in storage (an
 * SVG or HTML file written by an older bug or another code path) is handed
 * out as an opaque download: from our origin it would run with access to the
 * contractor's session.
 */
const INERT_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "video/mp4", "audio/wav", "audio/mp4", "audio/mpeg"]);

// Even if a browser did render a file as a document, it gets no scripts, no plugins and no same-origin access.
const LOCKDOWN = { "Content-Security-Policy": "default-src 'none'; sandbox", "X-Content-Type-Options": "nosniff" } as const;

/**
 * Private files exist only for the business owner and platform admins.
 * Everyone else gets the same answer as for an id that was never issued.
 */
async function assertMayRead(req: NextRequest, asset: Asset): Promise<void> {
  if (asset.visibility === "public") return;
  const user = await findSessionUser(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) throw notFound();
  if (isAdmin(user)) return;
  const business = await getBusiness(asset.businessId);
  if (business?.ownerUserId !== user.id) throw notFound();
}

type ByteRange = { start: number; end: number } | "unsatisfiable" | null;

/**
 * Single `bytes=` range against a file of `size` bytes. Null means "serve the
 * whole file": that is the correct answer to a malformed header and an allowed
 * one to a multi-range request, which no browser media player sends.
 */
function parseRange(header: string | null, size: number): ByteRange {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return null;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (start >= size) return "unsatisfiable";
  if (end < start) return null;
  return { start, end };
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((candidate) => {
    const value = candidate.trim();
    return value === "*" || value === etag || value === `W/${etag}`;
  });
}

const serve = publicRoute<undefined, undefined, MediaParams>({}, async ({ req, params }) => {
  // Ids are `ast_` plus letters and digits; anything else cannot exist, so skip the lookup.
  if (!/^[A-Za-z0-9_]{1,64}$/.test(params.id)) throw notFound();
  const asset = await getAsset(params.id);
  if (!asset) throw notFound();
  const variant = variantForFile(asset, params.file);
  if (!variant) throw notFound();
  await assertMayRead(req, asset);

  const key = variantKey(asset, variant);
  const store = await storage();
  const stored = await store.head(key);
  if (!stored) throw notFound();

  const isPublic = asset.visibility === "public";
  // The content behind an id never changes, so the hash (or the id) identifies it for good.
  const etag = `"${asset.sha256 ?? asset.id}${variant === "thumb" ? "-t" : ""}"`;
  const inert = INERT_TYPES.has(stored.contentType.split(";")[0].trim().toLowerCase());
  const headers = new Headers({
    ...LOCKDOWN,
    "Content-Type": inert ? stored.contentType : "application/octet-stream",
    // `params.file` is exactly the stored file name (checked above), so it is safe inside the quotes.
    "Content-Disposition": `${inert ? "inline" : "attachment"}; filename="${params.file}"`,
    "Accept-Ranges": "bytes",
    // Private files are checked against the session on every use: a cached copy would outlive a sign-out or a deletion.
    "Cache-Control": isPublic ? "public, max-age=31536000, immutable" : "private, no-cache",
    ETag: etag,
  });
  // Keeps a shared cache from handing one visitor's private file to another.
  if (!isPublic) headers.set("Vary", "Cookie");

  if (etagMatches(req.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });

  const head = req.method === "HEAD";
  // A range is only honoured when the client's copy (If-Range) is the file we still have.
  const ifRange = req.headers.get("if-range");
  const range = !ifRange || ifRange === etag ? parseRange(req.headers.get("range"), stored.size) : null;

  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${stored.size}`);
    headers.delete("Content-Disposition");
    return new Response(null, { status: 416, headers });
  }

  if (range) {
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${stored.size}`);
    headers.set("Content-Length", String(range.end - range.start + 1));
    if (head) return new Response(null, { status: 206, headers });
    const part = await store.getRange(key, range.start, range.end);
    if (!part) throw notFound();
    return new Response(new Uint8Array(part.data), { status: 206, headers });
  }

  headers.set("Content-Length", String(stored.size));
  if (head) return new Response(null, { status: 200, headers });
  const object = await store.get(key);
  if (!object) throw notFound();
  return new Response(new Uint8Array(object.data), { status: 200, headers });
});

/** Error answers (above all the 404 that hides a private file) must not be kept by a cache and replayed to the owner. */
async function handle(req: NextRequest, ctx: RouteContext<"/m/[id]/[file]">): Promise<Response> {
  const res = await serve(req, ctx);
  if (res.status >= 400 && res.status !== 416) {
    res.headers.set("Cache-Control", "no-store");
    for (const [name, value] of Object.entries(LOCKDOWN)) res.headers.set(name, value);
  }
  return res;
}

export const GET = handle;
export const HEAD = handle;
