import { z } from "zod";
import type { CreativeFormat } from "@/lib/types";
import { appRoute } from "@/server/http/route";
import { adVariant, isCreativeFormat } from "@/server/campaigns/dashboard";

export const dynamic = "force-dynamic";

const query = z.object({ format: z.custom<CreativeFormat>(isCreativeFormat, { error: "Choose one of the listed formats." }) });

/** The ad in another shape. Rendered on first request (a second or two), then served from storage. */
export const POST = appRoute<undefined, z.infer<typeof query>, { id: string }>({ query, limit: { name: "creatives-variant", limit: 60, windowMs: 60_000 }, perBusiness: { name: "creatives-variant-business", limit: 300, windowMs: 60 * 60_000 } }, async ({ business, params, query }) => ({
  variant: await adVariant(business, params.id, query.format),
}));
