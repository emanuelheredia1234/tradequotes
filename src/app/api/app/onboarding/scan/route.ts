import { z } from "zod";
import { updateBusiness } from "@/server/businesses/service";
import { badRequest, conflict } from "@/server/http/errors";
import { appRoute } from "@/server/http/route";
import { enqueue, kickJobs, latestJob } from "@/server/jobs/queue";
import { workerRunning } from "@/server/jobs/worker";
import { onboardingStatus } from "@/server/onboarding/progress";
import { normalizeWebsite } from "@/server/settings/profile";

export const dynamic = "force-dynamic";

const body = z.strictObject({
  /** The address to read; when left out, the one on file. */
  websiteUrl: z.string({ error: "Enter your website address." }).trim().max(300, { error: "That address is too long." }).optional(),
});

/**
 * Starts reading the contractor's website. One reading per business at a time:
 * asking again while one runs answers with its progress instead of starting another.
 */
export const POST = appRoute({ body, limit: { name: "onboarding-scan", limit: 20, windowMs: 10 * 60_000 }, perBusiness: { name: "onboarding-scan-business", limit: 20, windowMs: 60 * 60_000 } }, async ({ business, body }) => {
  let current = business;
  if (body.websiteUrl !== undefined) {
    const url = body.websiteUrl ? normalizeWebsite(body.websiteUrl) : null;
    if (!url) throw badRequest("Enter a website address like yourbusiness.com.", { websiteUrl: "Enter a website address like yourbusiness.com." });
    if (url !== business.websiteUrl) {
      const pending = await latestJob(business.id, "business.analyze_website");
      // The reading under way is for the old address; switching now would show its results under the new one.
      if (pending && (pending.status === "queued" || pending.status === "running")) {
        throw conflict("We are still reading your previous address. Try the new one when that finishes.");
      }
      current = await updateBusiness(business.id, { websiteUrl: url });
    }
  }
  if (!current.websiteUrl) throw badRequest("Enter your website address first.", { websiteUrl: "Enter a website address like yourbusiness.com." });

  const jobId = await enqueue("business.analyze_website", { businessId: current.id }, { dedupeKey: `analyze-site:${current.id}`, priority: 20, businessId: current.id });
  if (jobId && !workerRunning()) kickJobs(["business.analyze_website"]);
  return { started: jobId !== null, ...(await onboardingStatus(current)) };
});
