import type { EstimateInput } from "@/lib/dto/leads";
import { appRoute } from "@/server/http/route";
import { estimateInputSchema, saveEstimateVersion } from "@/server/leads/dashboard";

export const dynamic = "force-dynamic";

/** Saves the editor's content as a new estimate version, waiting for the contractor to send it. */
export const POST = appRoute<EstimateInput, undefined, { id: string }>({ body: estimateInputSchema }, async ({ params, body, business }) => ({
  estimate: await saveEstimateVersion(business, params.id, body),
}));
