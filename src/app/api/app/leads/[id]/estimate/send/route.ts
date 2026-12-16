import { appRoute } from "@/server/http/route";
import { sendLeadEstimate } from "@/server/leads/dashboard";

export const dynamic = "force-dynamic";

/** Emails the current estimate to the customer. Capped per business: every send is mail to a homeowner from our servers. */
export const POST = appRoute<undefined, undefined, { id: string }>({ perBusiness: { name: "estimate-send", limit: 120, windowMs: 60 * 60_000 } }, async ({ params, business }) => sendLeadEstimate(business.id, params.id));
