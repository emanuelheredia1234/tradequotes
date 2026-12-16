import { PREVIEW_PHOTO_HEADER } from "@/lib/dto/settings";
import { tooManyRequests } from "@/server/http/errors";
import { appRoute } from "@/server/http/route";
import { rateLimit } from "@/server/security/rate-limit";
import { brandPreviewSchema, renderBrandPreview } from "@/server/settings/profile";

export const dynamic = "force-dynamic";

// Rendering is CPU work, so the business is limited as well as the address: a contractor dragging a colour
// picker in two tabs must not be able to keep the server busy.
const PER_BUSINESS = { limit: 120, windowMs: 60_000 };

/** PNG of a real ad rendered with the unsaved brand values in the body. Never cached: it changes with every edit. */
export const POST = appRoute({ body: brandPreviewSchema, limit: { name: "brand-preview", limit: 150, windowMs: 60_000 } }, async ({ req, body, business }) => {
  const limited = rateLimit("brand-preview-business", business.id, PER_BUSINESS);
  if (!limited.ok) throw tooManyRequests(limited.retryAfterSeconds);
  const result = await renderBrandPreview(business, body, req.signal);
  // The browser already abandoned this request for a newer one; nobody reads the answer.
  if (!result) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  return new Response(new Uint8Array(result.png), {
    headers: {
      "content-type": "image/png",
      "content-length": String(result.png.length),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      [PREVIEW_PHOTO_HEADER]: result.withPhoto ? "1" : "0",
    },
  });
});
