import { z } from "zod";
import { appRoute } from "@/server/http/route";
import { qrTargetUrl, renderQr } from "@/server/settings/profile";

export const dynamic = "force-dynamic";

const query = z.strictObject({
  format: z.enum(["png", "svg"], { error: "Choose png or svg." }).default("png"),
  /** "1" asks the browser to save the file instead of showing it. */
  download: z.enum(["1"]).optional(),
});

/** Print-ready QR code for the business's quote page (through its tracked QR link when there is one). */
export const GET = appRoute({ query, limit: { name: "share-qr", limit: 120, windowMs: 10 * 60_000 } }, async ({ query, business }) => {
  const url = await qrTargetUrl(business);
  const body = await renderQr(url, query.format);
  const file = `${business.slug}-quote-qr.${query.format}`;
  return new Response(typeof body === "string" ? body : new Uint8Array(body), {
    headers: {
      "content-type": query.format === "svg" ? "image/svg+xml; charset=utf-8" : "image/png",
      "content-disposition": `${query.download ? "attachment" : "inline"}; filename="${file}"`,
      // The code points at a permanent link, but it is the contractor's own: never stored by shared caches.
      "cache-control": "private, no-cache",
      "x-content-type-options": "nosniff",
    },
  });
});
