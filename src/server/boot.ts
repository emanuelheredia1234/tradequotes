import "server-only";
import { getDb } from "./db/client";
import { jobSweepMinutes, workerMode } from "./env";
import { startWorker } from "./jobs/worker";
import { errorMessage, logger } from "./log";

const log = logger("boot");

/**
 * Starts everything the server process needs besides answering requests.
 * Returns immediately: the health check must pass while the database wakes up
 * and migrations run, or the host restarts the process in a loop.
 */
export function boot(): void {
  const inline = workerMode() === "inline";
  void getDb().then(
    async () => {
      log.info("database ready");
      // Loaded on demand: it pulls in image processing, which the start-up path does not need.
      if (inline) await (await import("./maintenance")).scheduleMaintenance();
    },
    // Not fatal: the next request (or the worker's next pass) tries again.
    (err) => log.error("database not ready at startup: " + errorMessage(err)),
  );
  if (inline) startWorker({ sweepMinutes: jobSweepMinutes() });
  else log.info("job worker is off in this process (WORKER_MODE=off)");
}
