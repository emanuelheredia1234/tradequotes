import { appRoute } from "@/server/http/route";
import { sendLeadEstimate } from "@/server/leads/dashboard";

export const dynamic = "force-dynamic";

/** Emails the current estimate to the customer. */
export const POST = appRoute<undefined, undefined, { id: string }>({}, async ({ params, business }) => sendLeadEstimate(business.id, params.id));
