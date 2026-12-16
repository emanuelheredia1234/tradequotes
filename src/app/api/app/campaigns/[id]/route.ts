import { appRoute } from "@/server/http/route";
import { campaignView } from "@/server/campaigns/dashboard";

export const dynamic = "force-dynamic";

/** One campaign, polled while its ads are being made. */
export const GET = appRoute<undefined, undefined, { id: string }>({ limit: { name: "campaigns-read", limit: 240, windowMs: 60_000 } }, async ({ business, params }) => ({
  campaign: await campaignView(business, params.id),
}));
