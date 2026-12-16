import { appRoute } from "@/server/http/route";
import { recalculateEstimate } from "@/server/leads/dashboard";

export const dynamic = "force-dynamic";

/** Runs the automatic estimate again; the page polls GET /api/app/leads/[id] until it is ready. */
export const POST = appRoute<undefined, undefined, { id: string }>({}, async ({ params, business }) => ({ lead: await recalculateEstimate(business.id, params.id) }));
