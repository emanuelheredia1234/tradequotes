import { z } from "zod";
import { appRoute } from "@/server/http/route";
import { previewPrice } from "@/server/services/preview";
import { parseServiceFields } from "@/server/services/schema";

export const dynamic = "force-dynamic";

const body = z.strictObject({
  service: z.unknown(),
  answers: z.record(z.string().max(40), z.union([z.string().max(500), z.number(), z.boolean()])),
});

/**
 * Prices unsaved service fields for sample answers with the real estimate
 * engine. Called as the contractor types, so the limit is generous.
 */
export const POST = appRoute({ body, limit: { name: "price-preview", limit: 600, windowMs: 60_000 } }, async ({ business, body }) => ({
  preview: previewPrice(parseServiceFields(body.service, "service"), body.answers, { showTiers: business.settings.estimate.showTiers }),
}));
