import { adminRoute } from "@/server/http/route";
import { retryFailedJob } from "@/server/admin/jobs";

export const dynamic = "force-dynamic";

/** Runs a failed background job again. */
export const POST = adminRoute<undefined, undefined, { id: string }>({ limit: { name: "admin-retry", limit: 60, windowMs: 60_000 } }, async ({ params }) => ({
  job: await retryFailedJob(params.id),
}));
