/**
 * Stand-in for the request scope that `after()` from next/server needs. The
 * route tests replace `after` with `deferred.after` and wait for the scheduled
 * work with `deferred.flush()`, the way the server runs it once the response
 * has gone out. This file imports nothing so the mock factory can load it.
 */
const pending: Promise<unknown>[] = [];

export const deferred = {
  after(task: unknown): void {
    pending.push(typeof task === "function" ? Promise.resolve().then(task as () => unknown) : Promise.resolve(task));
  },
  /** Work scheduled and not yet flushed. */
  get scheduled(): number {
    return pending.length;
  },
  async flush(): Promise<void> {
    while (pending.length) await pending.shift();
  },
};
