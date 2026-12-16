import "server-only";
import { EventEmitter } from "node:events";
import os from "node:os";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, rowsOf, schema, type DbOrTx } from "../db/client";
import { newId } from "@/lib/ids";
import { errorMessage, logger } from "../log";
import type { Job } from "../db/schema";
import type { JobContext, JobHandlers, JobPayloads, JobType } from "./types";

const log = logger("jobs");

const LEASE_SECONDS = 120;
const HEARTBEAT_MS = 30_000;

const globalKey = Symbol.for("tradequotes.jobs");
interface QueueState {
  emitter: EventEmitter;
  workerId: string;
  handlers: Partial<JobHandlers> | null;
  loadHandlers: (() => Promise<JobHandlers>) | null;
  heavyRunning: number;
}
type G = typeof globalThis & { [globalKey]?: QueueState };
const state: QueueState = ((globalThis as G)[globalKey] ??= {
  emitter: new EventEmitter(),
  workerId: `${os.hostname()}:${process.pid}:${Math.random().toString(36).slice(2, 8)}`,
  handlers: null,
  loadHandlers: null,
  heavyRunning: 0,
});
state.emitter.setMaxListeners(50);

/** Handlers are registered lazily so importing the queue never pulls in the rendering or AI code. */
export function setJobHandlerLoader(loader: () => Promise<JobHandlers>): void {
  state.loadHandlers = loader;
  state.handlers = null;
}

async function handlers(): Promise<Partial<JobHandlers>> {
  if (state.handlers) return state.handlers;
  if (!state.loadHandlers) {
    const mod = await import("./handlers");
    state.loadHandlers = async () => mod.jobHandlers;
  }
  state.handlers = await state.loadHandlers();
  return state.handlers;
}

export interface EnqueueOptions {
  runAt?: Date;
  delayMs?: number;
  /** Lower runs first. Default 100; user-facing work uses 10-50. */
  priority?: number;
  /** While a job with this key is queued or running, enqueueing again is a no-op. */
  dedupeKey?: string;
  /** Defaults to the handler's own maxAttempts, then 3. */
  maxAttempts?: number;
  businessId?: string;
}

/** Adds a job. Returns its id, or null when an identical job is already pending. */
export async function enqueue<T extends JobType>(
  type: T,
  payload: JobPayloads[T],
  opts: EnqueueOptions = {},
  tx?: DbOrTx,
): Promise<string | null> {
  const db = tx ?? (await getDb());
  const id = newId("job");
  const runAt = opts.runAt ?? new Date(Date.now() + (opts.delayMs ?? 0));
  // A handler may declare how often its job is worth retrying; an explicit option still wins.
  const maxAttempts = opts.maxAttempts ?? (await handlers())[type]?.maxAttempts ?? 3;
  const inserted = await db
    .insert(schema.jobs)
    .values({
      id,
      type,
      payload: payload as Record<string, unknown>,
      priority: opts.priority ?? 100,
      runAt,
      maxAttempts,
      dedupeKey: opts.dedupeKey ?? null,
      businessId: opts.businessId ?? null,
    })
    .onConflictDoNothing({ target: schema.jobs.dedupeKey, where: sql`status in ('queued', 'running')` })
    .returning({ id: schema.jobs.id });
  if (inserted.length === 0) return null;
  // Always wake the worker: it either runs the job now or re-arms its timer for the new due time.
  wakeWorker();
  // Inside the caller's transaction the row stays invisible until it commits, and a worker
  // woken too early would find nothing and sleep until its next sweep. Nudge it again shortly.
  if (tx) for (const ms of [150, 1500]) setTimeout(wakeWorker, ms).unref?.();
  return id;
}

function wakeWorker(): void {
  state.emitter.emit("wake");
}

export function onWake(listener: () => void): () => void {
  state.emitter.on("wake", listener);
  return () => state.emitter.off("wake", listener);
}

/** When the earliest queued job becomes due, or null with an empty queue. */
export async function nextDueAt(): Promise<Date | null> {
  const db = await getDb();
  const rows = rowsOf<{ next: string | Date | null }>(await db.execute(sql`select min(run_at) as next from jobs where status = 'queued'`));
  const next = rows[0]?.next;
  return next ? new Date(next) : null;
}

/** On shutdown: gives this process's unfinished jobs back to the queue without spending an attempt. */
export async function releaseOwnJobs(): Promise<void> {
  const db = await getDb();
  await db.execute(sql`
    update jobs set status = 'queued', locked_by = null, locked_until = null,
      attempts = greatest(attempts - 1, 0), run_at = now()
    where status = 'running' and locked_by = ${state.workerId}`);
}

/** Puts jobs whose worker died (lease expired) back in the queue, or fails them when out of attempts. */
export async function recoverStaleJobs(): Promise<number> {
  const db = await getDb();
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      update jobs set
        status = case when attempts >= max_attempts then 'failed' else 'queued' end,
        last_error = coalesce(last_error, 'Worker stopped before the job finished'),
        finished_at = case when attempts >= max_attempts then now() else null end,
        locked_by = null, locked_until = null
      where status = 'running' and locked_until < now()
      returning id`),
  );
  return rows.length;
}

async function claim(limit: number, opts: { excludeHeavy: boolean; types?: JobType[] }): Promise<Job[]> {
  if (limit <= 0) return [];
  const db = await getDb();
  const all = await handlers();
  const heavyTypes = (Object.keys(all) as JobType[]).filter((t) => all[t]?.heavy);
  const conditions = [sql`status = 'queued'`, sql`run_at <= now()`];
  if (opts.excludeHeavy && heavyTypes.length) {
    conditions.push(sql`type not in (${sql.join(heavyTypes.map((t) => sql`${t}`), sql`, `)})`);
  }
  if (opts.types?.length) conditions.push(sql`type in (${sql.join(opts.types.map((t) => sql`${t}`), sql`, `)})`);
  const claimed = rowsOf<{ id: string }>(
    await db.execute(sql`
      update jobs set status = 'running', locked_by = ${state.workerId},
        locked_until = now() + make_interval(secs => ${LEASE_SECONDS}),
        attempts = attempts + 1, started_at = now()
      where id in (
        select id from jobs where ${sql.join(conditions, sql` and `)}
        order by priority asc, run_at asc limit ${limit} for update skip locked)
      returning id`),
  );
  if (claimed.length === 0) return [];
  const jobs = await db
    .select()
    .from(schema.jobs)
    .where(inArray(schema.jobs.id, claimed.map((r) => r.id)));
  return jobs.sort((a, b) => a.priority - b.priority || a.runAt.getTime() - b.runAt.getTime());
}

function defaultRetryDelay(attempt: number): number {
  return Math.min(15 * 60_000, 20_000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 3000);
}

async function execute(job: Job): Promise<void> {
  const db = await getDb();
  const all = await handlers();
  const handler = all[job.type as JobType] as JobHandlers[JobType] | undefined;
  const heartbeat = setInterval(() => {
    db.execute(sql`update jobs set locked_until = now() + make_interval(secs => ${LEASE_SECONDS}) where id = ${job.id} and status = 'running'`).catch(
      () => undefined,
    );
  }, HEARTBEAT_MS);
  heartbeat.unref?.();
  if (handler?.heavy) state.heavyRunning += 1;
  const ctx: JobContext = {
    jobId: job.id,
    attempt: job.attempts,
    maxAttempts: job.maxAttempts,
    async progress(pct, note) {
      await db
        .update(schema.jobs)
        .set({ progress: { pct: Math.max(0, Math.min(100, Math.round(pct))), note } })
        .where(eq(schema.jobs.id, job.id));
    },
  };
  try {
    if (!handler) throw new Error(`No handler registered for job type "${job.type}"`);
    const result = await handler.run(job.payload as never, ctx);
    await db
      .update(schema.jobs)
      .set({ status: "succeeded", result: result ?? null, finishedAt: new Date(), lockedBy: null, lockedUntil: null, lastError: null, progress: { pct: 100 } })
      .where(eq(schema.jobs.id, job.id));
  } catch (err) {
    const message = errorMessage(err).slice(0, 2000);
    const final = job.attempts >= job.maxAttempts || (err as { noRetry?: boolean })?.noRetry === true;
    log.warn(`job ${job.type} ${final ? "failed" : "will retry"}: ${message}`, { jobId: job.id, attempt: job.attempts });
    if (final) {
      await db
        .update(schema.jobs)
        .set({ status: "failed", lastError: message, finishedAt: new Date(), lockedBy: null, lockedUntil: null })
        .where(eq(schema.jobs.id, job.id));
      try {
        await handler?.onGiveUp?.(job.payload as never, message);
      } catch (hookErr) {
        log.error("onGiveUp failed: " + errorMessage(hookErr), { jobId: job.id });
      }
    } else {
      const delay = handler?.retryDelayMs?.(job.attempts) ?? defaultRetryDelay(job.attempts);
      await db
        .update(schema.jobs)
        .set({ status: "queued", lastError: message, runAt: new Date(Date.now() + delay), lockedBy: null, lockedUntil: null })
        .where(eq(schema.jobs.id, job.id));
    }
  } finally {
    clearInterval(heartbeat);
    if (handler?.heavy) state.heavyRunning -= 1;
  }
}

/** Claims up to `slots` ready jobs and runs them. Resolves with how many started. */
export async function runBatch(slots: number, types?: JobType[]): Promise<{ started: number; done: Promise<void> }> {
  const jobs = await claim(slots, { excludeHeavy: state.heavyRunning > 0, types });
  // Never run two heavy jobs at once, even when claimed together.
  const all = await handlers();
  const heavy = jobs.filter((j) => all[j.type as JobType]?.heavy);
  const light = jobs.filter((j) => !all[j.type as JobType]?.heavy);
  const done = Promise.all([
    ...light.map((j) => execute(j)),
    (async () => {
      for (const j of heavy) await execute(j);
    })(),
  ]).then(() => undefined);
  return { started: jobs.length, done };
}

/**
 * Runs ready jobs in this call until none are left or the time budget is spent.
 * Used by tests, the cron endpoint and status endpoints on hosts without an
 * always-on worker.
 */
export async function drainJobs(opts: { maxMs?: number; types?: JobType[] } = {}): Promise<number> {
  const deadline = Date.now() + (opts.maxMs ?? 30_000);
  let total = 0;
  await recoverStaleJobs();
  while (Date.now() < deadline) {
    const { started, done } = await runBatch(2, opts.types);
    if (started === 0) break;
    total += started;
    await done;
  }
  return total;
}

/** Fire-and-forget nudge so freshly queued work starts even without the worker loop. */
export function kickJobs(types?: JobType[]): void {
  runBatch(1, types).then(
    ({ done }) => done,
    (err) => log.error("kick failed: " + errorMessage(err)),
  );
}

export async function jobById(id: string): Promise<Job | null> {
  const db = await getDb();
  const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, id));
  return job ?? null;
}

/** Most recent job of a type for a business, for progress displays. */
export async function latestJob(businessId: string, type: JobType): Promise<Job | null> {
  const db = await getDb();
  const [job] = await db
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, businessId), eq(schema.jobs.type, type)))
    .orderBy(desc(schema.jobs.createdAt))
    .limit(1);
  return job ?? null;
}

/** Marks an error as permanent so the queue does not retry it. */
export class PermanentJobError extends Error {
  readonly noRetry = true;
}
