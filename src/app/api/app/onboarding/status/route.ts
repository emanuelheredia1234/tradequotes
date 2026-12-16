import { appRoute } from "@/server/http/route";
import { kickJobs } from "@/server/jobs/queue";
import { workerRunning } from "@/server/jobs/worker";
import { onboardingStatus } from "@/server/onboarding/progress";

export const dynamic = "force-dynamic";

/** Where setup stands and how the website reading is going; polled while the scan runs. */
export const GET = appRoute({ limit: { name: "onboarding-read", limit: 240, windowMs: 60_000 } }, async ({ business }) => {
  const status = await onboardingStatus(business);
  // Hosts without the always-on worker still make progress while someone watches.
  if (!workerRunning() && status.website.state === "queued") kickJobs(["business.analyze_website"]);
  return status;
});
