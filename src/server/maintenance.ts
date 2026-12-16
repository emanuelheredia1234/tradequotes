import "server-only";
import { and, eq, isNotNull, isNull, lt, or } from "drizzle-orm";
import { DateTime } from "luxon";
import { deleteExpiredSessions } from "./auth/session";
import { getDb, schema } from "./db/client";
import { enqueue } from "./jobs/queue";
import { errorMessage, logger } from "./log";
import { deleteAsset } from "./media/assets";

const log = logger("maintenance");
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Customers who leave the quote form behind leave their photos behind too; these are private and must not linger. */
const DRAFT_PHOTO_TTL_MS = 48 * HOUR_MS;
const SUCCEEDED_JOB_TTL_MS = 14 * DAY_MS;
const FAILED_JOB_TTL_MS = 60 * DAY_MS;
const WEBHOOK_EVENT_TTL_MS = 30 * DAY_MS;
/** Photos removed per run; the next day's run continues where this one stopped. */
const DRAFT_BATCH = 500;

/** Dedupe key for the run due on a given UTC day, so a restart never queues the same day twice. */
function dailyKey(at: Date): string {
  return `maintenance:${DateTime.fromJSDate(at, { zone: "utc" }).toISODate()}`;
}

/**
 * Makes sure a maintenance run is scheduled. Called when the server starts;
 * every run schedules the next one, so this only matters on a fresh database.
 */
export async function scheduleMaintenance(delayMs = 15 * 60_000): Promise<void> {
  const runAt = new Date(Date.now() + delayMs);
  await enqueue("maintenance.daily", {}, { runAt, dedupeKey: dailyKey(runAt), priority: 500 });
}

async function deleteAbandonedDraftPhotos(): Promise<number> {
  const db = await getDb();
  const stale = await db
    .select()
    .from(schema.assets)
    .where(
      and(
        eq(schema.assets.kind, "lead_photo"),
        isNull(schema.assets.leadId),
        isNotNull(schema.assets.draftKey),
        lt(schema.assets.createdAt, new Date(Date.now() - DRAFT_PHOTO_TTL_MS)),
      ),
    )
    .limit(DRAFT_BATCH);
  let removed = 0;
  for (const asset of stale) {
    try {
      await deleteAsset(asset);
      removed += 1;
    } catch (err) {
      log.warn("could not delete an abandoned draft photo", { assetId: asset.id, error: errorMessage(err) });
    }
  }
  return removed;
}

/** Job: housekeeping that keeps private data and table sizes in check. Schedules tomorrow's run before it starts work. */
export async function runDailyMaintenance(): Promise<Record<string, unknown>> {
  const next = new Date(Date.now() + DAY_MS);
  await enqueue("maintenance.daily", {}, { runAt: next, dedupeKey: dailyKey(next), priority: 500 });

  const db = await getDb();
  const now = Date.now();
  const draftPhotos = await deleteAbandonedDraftPhotos();
  await deleteExpiredSessions();
  await db
    .delete(schema.passwordResets)
    .where(or(isNotNull(schema.passwordResets.usedAt), lt(schema.passwordResets.expiresAt, new Date(now - DAY_MS))));
  const jobs = await db
    .delete(schema.jobs)
    .where(
      or(
        and(eq(schema.jobs.status, "succeeded"), lt(schema.jobs.finishedAt, new Date(now - SUCCEEDED_JOB_TTL_MS))),
        and(eq(schema.jobs.status, "failed"), lt(schema.jobs.finishedAt, new Date(now - FAILED_JOB_TTL_MS))),
      ),
    )
    .returning({ id: schema.jobs.id });
  const webhooks = await db
    .delete(schema.webhookEvents)
    .where(lt(schema.webhookEvents.receivedAt, new Date(now - WEBHOOK_EVENT_TTL_MS)))
    .returning({ id: schema.webhookEvents.id });
  return { draftPhotos, jobs: jobs.length, webhookEvents: webhooks.length };
}
