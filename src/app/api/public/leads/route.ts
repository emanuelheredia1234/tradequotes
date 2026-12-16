import type { LeadSubmissionResult } from "@/lib/api";
import { publicRoute } from "@/server/http/route";
import { notFound } from "@/server/http/errors";
import { getBusinessBySlug, quotePath } from "@/server/businesses/service";
import { createLead, leadSubmissionSchema } from "@/server/leads/intake";
import { estimatePath } from "@/server/leads/compose";

export const dynamic = "force-dynamic";

/** Submits a quote request. Answers with the path of the estimate page. */
export const POST = publicRoute({ body: leadSubmissionSchema, limit: { name: "lead-submit", limit: 20, windowMs: 10 * 60_000 } }, async ({ body, ip, req }) => {
  const business = await getBusinessBySlug(body.slug);
  if (!business) throw notFound("This quote page is not available.");
  const { lead } = await createLead(business, body, { ip, userAgent: req.headers.get("user-agent") });
  // A dropped (automated) submission gets the same shape of answer as a real one.
  const result: LeadSubmissionResult = { estimatePath: lead ? estimatePath(lead) : `${quotePath(business)}?sent=1` };
  return result as unknown as Record<string, unknown>;
});
