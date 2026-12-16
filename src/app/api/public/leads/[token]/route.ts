import { publicRoute } from "@/server/http/route";
import { notFound } from "@/server/http/errors";
import { estimateView, leadByToken } from "@/server/leads/view";

export const dynamic = "force-dynamic";

/** Current state of a quote request for its estimate page (polled while the estimate is prepared). */
export const GET = publicRoute<undefined, undefined, { token: string }>({ limit: { name: "estimate-poll", limit: 240, windowMs: 60_000 } }, async ({ params }) => {
  const found = await leadByToken(params.token);
  if (!found) throw notFound("This estimate link is not valid.");
  const view = await estimateView(found.lead, found.business, { record: false });
  return view as unknown as Record<string, unknown>;
});
