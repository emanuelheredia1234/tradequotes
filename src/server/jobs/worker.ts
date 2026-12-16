import "server-only";
import { nextDueAt, onWake, recoverStaleJobs, releaseOwnJobs, runBatch } from "./queue";
import { errorMessage, logger } from "../log";

const log = logger("worker");

const globalKey = Symbol.for("tradequotes.worker");
interface WorkerState {
  running: boolean;
  stop: (() => void) | null;
  active: number;
}
type G = typeof globalThis & { [globalKey]?: WorkerState };
const state: WorkerState = ((globalThis as G)[globalKey] ??= { running: false, stop: null, active: 0 });

export interface WorkerOptions {
  /** Jobs running at once in this process. */
  concurrency?: number;
  /**
   * Longest the worker sleeps with nothing scheduled. The worker is woken
   * directly whenever a job is added and sets a timer for the next due job, so
   * this is only a safety net. It is deliberately long: a hosted database that
   * bills while "active" would otherwise never get to sleep.
   */
  sweepMinutes?: number;
}

/**
 * Starts the in-process worker loop. Safe to call more than once (hot reload,
 * repeated instrumentation): only one loop ever runs per process.
 */
export function startWorker(opts: WorkerOptions = {}): void {
  if (state.running) return;
  state.running = true;
  const concurrency = Math.max(1, opts.concurrency ?? 3);
  const sweepMs = Math.max(1, opts.sweepMinutes ?? 30) * 60_000;
  let stopped = false;
  let wake: (() => void) | null = null;
  let pendingWake = false;
  let lastRecover = 0;

  const unsubscribe = onWake(() => {
    pendingWake = true;
    wake?.();
  });
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (pendingWake) return resolve();
      const timer = setTimeout(done, ms);
      timer.unref?.();
      function done() {
        clearTimeout(timer);
        wake = null;
        resolve();
      }
      wake = done;
    });

  const onSignal = () => {
    if (stopped) return;
    stopped = true;
    wake?.();
    // Hand unfinished jobs back so the next process picks them up at once.
    releaseOwnJobs().catch(() => undefined);
  };
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);

  state.stop = () => {
    stopped = true;
    unsubscribe();
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
    wake?.();
    state.running = false;
    state.stop = null;
  };

  (async () => {
    log.info(`started (concurrency ${concurrency}, sweep every ${Math.round(sweepMs / 60_000)} min)`);
    while (!stopped) {
      pendingWake = false;
      let sleepFor = sweepMs;
      try {
        const now = Date.now();
        if (now - lastRecover >= Math.min(sweepMs, 10 * 60_000)) {
          lastRecover = now;
          const recovered = await recoverStaleJobs();
          if (recovered) log.warn(`requeued ${recovered} stale job(s)`);
        }
        const free = concurrency - state.active;
        if (free > 0) {
          const { started, done } = await runBatch(free);
          if (started > 0) {
            state.active += started;
            done.finally(() => {
              state.active -= started;
              pendingWake = true;
              wake?.();
            });
            continue; // more may be ready
          }
        }
        const next = await nextDueAt();
        if (next) sleepFor = Math.min(sweepMs, Math.max(50, next.getTime() - Date.now()));
        // While jobs are in flight their completion wakes the loop; no polling needed.
      } catch (err) {
        log.error("loop error: " + errorMessage(err));
        sleepFor = 15_000;
      }
      await sleep(sleepFor);
    }
    log.info("stopped");
  })();
}

export function stopWorker(): void {
  state.stop?.();
}

export function workerRunning(): boolean {
  return state.running;
}
