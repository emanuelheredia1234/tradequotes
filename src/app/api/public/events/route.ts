import type { NextRequest } from "next/server";
import { z } from "zod";
import { afterResponse } from "@/server/analytics/defer";
import { sanitizePublicMeta, track } from "@/server/analytics/events";
import { getBusinessBySlug } from "@/server/businesses/service";
import { appUrl } from "@/server/env";
import { publicRoute } from "@/server/http/route";
import { findBusinessLink } from "@/server/links/service";
import { rateLimit } from "@/server/security/rate-limit";

export const dynamic = "force-dynamic";

/** Larger than any event the quote form sends; anything bigger is not ours. */
const MAX_BODY_BYTES = 4096;

/**
 * Events one business may receive a minute, whoever sends them. The per-address
 * limit alone does not stop many addresses (or many visitors' browsers, driven
 * by another site) from filling one contractor's numbers; a busy quote page
 * sends a small fraction of this.
 */
const BUSINESS_LIMIT = { limit: 600, windowMs: 60_000 };

const eventSchema = z.object({
  slug: z.string().min(1).max(64),
  type: z.enum(["form_view", "form_start", "form_step", "photo_upload", "booking_started"]),
  visitorId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  src: z.string().max(32).optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});

type FormEvent = z.infer<typeof eventSchema>;

/**
 * The body as text, or null when it is larger than the limit. Read in pieces
 * so a body sent without a length (chunked) is never held in memory whole.
 */
async function readCapped(req: NextRequest, max: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseEvent(text: string | null): FormEvent | null {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = eventSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Beacons come from our own quote page, which may sit in an iframe on the
 * contractor's site but is still served from here. A browser on another site
 * says so in Origin or Sec-Fetch-Site; such events are not ours to count.
 */
function fromOwnPage(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (origin) {
    let host: string;
    try {
      host = new URL(origin).host;
    } catch {
      return false;
    }
    const forwarded = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    return host === new URL(appUrl()).host || host === forwarded?.split(",")[0].trim();
  }
  return req.headers.get("sec-fetch-site") !== "cross-site";
}

async function store(event: FormEvent): Promise<void> {
  const business = await getBusinessBySlug(event.slug);
  if (!business || !rateLimit("events-business", business.id, BUSINESS_LIMIT).ok) return;
  // Only a link of this business may be credited with the visit.
  const link = event.src ? await findBusinessLink(business.id, event.src) : null;
  await track({ businessId: business.id, type: event.type, visitorId: event.visitorId, linkCode: link?.code ?? null, meta: sanitizePublicMeta(event.meta) });
}

/**
 * Funnel events from the quote form (viewed, started, step done, photo added,
 * booking started). The form sends them with `navigator.sendBeacon`, which
 * posts JSON as text/plain and never reads the answer, so the body is parsed
 * here whatever its content type and every request is answered 204 at once.
 * Invalid events are dropped without a word: nothing useful can be told to a beacon.
 */
export const POST = publicRoute({ limit: { name: "events", limit: 120, windowMs: 60_000 } }, async ({ req }) => {
  const event = fromOwnPage(req) ? parseEvent(await readCapped(req, MAX_BODY_BYTES)) : null;
  if (event) afterResponse("form event", () => store(event));
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
});
