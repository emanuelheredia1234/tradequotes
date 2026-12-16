import { appRoute } from "@/server/http/route";
import { recalculateEstimate } from "@/server/leads/dashboard";

export const dynamic = "force-dynamic";

/**
 * Runs the automatic estimate again; the page polls GET /api/app/leads/[id] until it is ready.
 * Each run can be a model call paid for by the platform, hence the cap per business.
 */
export const POST = appRoute<undefined, undefined, { id: string }>({ perBusiness: { name: "estimate-recalculate", limit: 60, windowMs: 60 * 60_000 } }, async ({ params, business }) => ({ lead: await recalculateEstimate(business.id, params.id) }));
