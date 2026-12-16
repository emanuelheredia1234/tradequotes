import { appRoute } from "@/server/http/route";
import { adsOverview, newCampaignSchema, startCampaign, type NewCampaign } from "@/server/campaigns/dashboard";

export const dynamic = "force-dynamic";

/** The latest campaigns with their ads and render progress. */
export const GET = appRoute({ limit: { name: "campaigns-read", limit: 240, windowMs: 60_000 } }, async ({ business }) => ({ overview: await adsOverview(business) }));

/** Starts a new set of ads; planning and rendering run in the background. */
export const POST = appRoute<NewCampaign>({ body: newCampaignSchema, limit: { name: "campaigns-create", limit: 10, windowMs: 10 * 60_000 } }, async ({ business, body }) => ({
  campaign: await startCampaign(business, body),
}));
