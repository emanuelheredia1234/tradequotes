import { appRoute } from "@/server/http/route";
import { stopLeadFollowUps } from "@/server/leads/dashboard";

export const dynamic = "force-dynamic";

/** Ends the follow-up emails for one request. */
export const POST = appRoute<undefined, undefined, { id: string }>({}, async ({ params, business }) => ({ followUps: await stopLeadFollowUps(business.id, params.id) }));
