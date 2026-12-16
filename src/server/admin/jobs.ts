import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "../db/client";
import { conflict, notFound } from "../http/errors";
import { kickJobs } from "../jobs/queue";
import type { JobType } from "../jobs/types";

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string }; message?: string };
  return e?.code === "23505" || e?.cause?.code === "23505" || /duplicate key|unique constraint/i.test(String(e?.message ?? ""));
}

/**
 * Puts a failed job back in the queue with a fresh set of attempts. Only a
 * job that is still failed is touched, so two clicks never run it twice.
 */
export async function retryFailedJob(jobId: string): Promise<{ id: string; type: string }> {
  const db = await getDb();
  let rows: { id: string; type: string }[];
  try {
    rows = await db
      .update(schema.jobs)
      .set({ status: "queued", attempts: 0, runAt: new Date(), finishedAt: null, lockedBy: null, lockedUntil: null, progress: null })
      .where(and(eq(schema.jobs.id, jobId), eq(schema.jobs.status, "failed")))
      .returning({ id: schema.jobs.id, type: schema.jobs.type });
  } catch (err) {
    // The same work was queued again since (same dedupe key); running both would do it twice.
    if (isUniqueViolation(err)) throw conflict("A newer copy of this job is already waiting to run.");
    throw err;
  }
  const [job] = rows;
  if (!job) {
    const [existing] = await db.select({ status: schema.jobs.status }).from(schema.jobs).where(eq(schema.jobs.id, jobId));
    if (!existing) throw notFound("That job was not found.");
    throw conflict("This job is no longer failed.");
  }
  // A plain update does not wake the worker, which may be asleep until its next sweep; start the job now.
  kickJobs([job.type as JobType]);
  return job;
}
