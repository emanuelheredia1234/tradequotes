import { appRoute } from "@/server/http/route";
import { leadPatchSchema, leadPollState, updateLead, type LeadPatch } from "@/server/leads/dashboard";

export const dynamic = "force-dynamic";

type LeadParams = { id: string };

/** Polled by the request page while an estimate is being recalculated. */
export const GET = appRoute<undefined, undefined, LeadParams>({}, async ({ params, business }) => ({ lead: await leadPollState(business.id, params.id) }));

/** Private notes and outcome changes (won, lost, not a real request, reopen). */
export const PATCH = appRoute<LeadPatch, undefined, LeadParams>({ body: leadPatchSchema }, async ({ params, body, business }) => updateLead(business.id, params.id, body));
