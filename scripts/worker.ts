/**
 * Runs the background job worker as its own process.
 *
 *   npm run worker
 *
 * Not needed on a single always-on machine, where the web process runs the
 * worker itself. Use it when the web process is started with WORKER_MODE=off
 * (for example to keep video rendering off the machine that serves pages).
 */
import "./_env";
import { closeDb, getDb } from "@/server/db/client";
import { jobSweepMinutes } from "@/server/env";
import { startWorker, stopWorker } from "@/server/jobs/worker";

await getDb();
startWorker({ sweepMinutes: jobSweepMinutes() });
console.log("Worker running. Press Ctrl+C to stop.");

// The worker's timers do not keep the process alive on their own.
const keepAlive = setInterval(() => undefined, 60_000);

async function shutdown(): Promise<void> {
  clearInterval(keepAlive);
  stopWorker();
  // Give the worker's own signal handler a moment to hand unfinished jobs back.
  await new Promise((resolve) => setTimeout(resolve, 500));
  await closeDb().catch(() => undefined);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
