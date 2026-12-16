import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { PermanentJobError, drainJobs, enqueue, jobById, onWake, recoverStaleJobs, setJobHandlerLoader } from "@/server/jobs/queue";
import type { JobHandlers } from "@/server/jobs/types";

const calls: string[] = [];
let failTimes = 0;
let gaveUp: string[] = [];

function handlers(overrides: Partial<JobHandlers> = {}): JobHandlers {
  const noop = { run: async () => undefined };
  return {
    "business.analyze_website": noop,
    "assets.analyze_photos": noop,
    "campaign.generate": noop,
    "creative.render": { heavy: true, run: async (p) => void calls.push("render:" + p.creativeId) },
    "post.publish": noop,
    "post.sync": noop,
    "lead.estimate": {
      maxAttempts: 3,
      retryDelayMs: () => 0,
      async run(p, ctx) {
        calls.push(`estimate:${p.leadId}:${ctx.attempt}`);
        if (failTimes > 0) {
          failTimes -= 1;
          throw new Error("temporary");
        }
        await ctx.progress(50, "half");
        return { ok: true };
      },
      async onGiveUp(p, error) {
        gaveUp.push(`${p.leadId}:${error}`);
      },
    },
    "email.send": {
      async run() {
        throw new PermanentJobError("bad address");
      },
      async onGiveUp(p, error) {
        gaveUp.push(`${p.emailId}:${error}`);
      },
    },
    "social.sync": noop,
    "lead.follow_up": noop,
    "booking.reminder": noop,
    "maintenance.daily": noop,
    ...overrides,
  } as JobHandlers;
}

beforeEach(async () => {
  calls.length = 0;
  gaveUp = [];
  failTimes = 0;
  setJobHandlerLoader(async () => handlers());
  const db = await getDb();
  await db.delete(schema.jobs);
});

afterAll(async () => {
  await closeDb();
});

describe("job queue", () => {
  it("runs a job and stores its result", async () => {
    const id = await enqueue("lead.estimate", { leadId: "led_1" });
    expect(id).toBeTruthy();
    expect(await drainJobs()).toBe(1);
    const job = await jobById(id!);
    expect(job?.status).toBe("succeeded");
    expect(job?.result).toEqual({ ok: true });
    expect(job?.progress).toEqual({ pct: 100 });
    expect(calls).toEqual(["estimate:led_1:1"]);
  });

  it("retries failures and then succeeds", async () => {
    failTimes = 2;
    const id = await enqueue("lead.estimate", { leadId: "led_2" });
    await drainJobs();
    const job = await jobById(id!);
    expect(job?.status).toBe("succeeded");
    expect(job?.attempts).toBe(3);
    expect(calls).toEqual(["estimate:led_2:1", "estimate:led_2:2", "estimate:led_2:3"]);
  });

  it("gives up after max attempts and calls onGiveUp once", async () => {
    failTimes = 99;
    const id = await enqueue("lead.estimate", { leadId: "led_3" });
    await drainJobs();
    const job = await jobById(id!);
    expect(job?.status).toBe("failed");
    expect(job?.attempts).toBe(3);
    expect(gaveUp).toEqual(["led_3:temporary"]);
  });

  it("does not retry permanent errors", async () => {
    const id = await enqueue("email.send", { emailId: "eml_1" });
    await drainJobs();
    const job = await jobById(id!);
    expect(job?.status).toBe("failed");
    expect(job?.attempts).toBe(1);
    expect(gaveUp).toEqual(["eml_1:bad address"]);
  });

  it("deduplicates pending jobs but allows a new one after completion", async () => {
    const a = await enqueue("creative.render", { creativeId: "crv_1" }, { dedupeKey: "render:crv_1" });
    const b = await enqueue("creative.render", { creativeId: "crv_1" }, { dedupeKey: "render:crv_1" });
    expect(a).toBeTruthy();
    expect(b).toBeNull();
    await drainJobs();
    expect(calls).toEqual(["render:crv_1"]);
    const c = await enqueue("creative.render", { creativeId: "crv_1" }, { dedupeKey: "render:crv_1" });
    expect(c).toBeTruthy();
  });

  it("does not run jobs scheduled for later and honours priority", async () => {
    await enqueue("creative.render", { creativeId: "later" }, { delayMs: 60_000 });
    await enqueue("creative.render", { creativeId: "low" }, { priority: 200 });
    await enqueue("creative.render", { creativeId: "high" }, { priority: 10 });
    await drainJobs();
    expect(calls).toEqual(["render:high", "render:low"]);
  });

  it("requeues jobs whose lease expired", async () => {
    const db = await getDb();
    const id = await enqueue("lead.estimate", { leadId: "led_4" });
    await db
      .update(schema.jobs)
      .set({ status: "running", attempts: 1, lockedBy: "dead", lockedUntil: new Date(Date.now() - 1000) })
      .where(eq(schema.jobs.id, id!));
    expect(await recoverStaleJobs()).toBe(1);
    await drainJobs();
    const job = await jobById(id!);
    expect(job?.status).toBe("succeeded");
    expect(job?.attempts).toBe(2);
  });

  it("takes the retry limit from the handler unless the caller sets one", async () => {
    setJobHandlerLoader(async () => handlers({ "post.sync": { maxAttempts: 7, run: async () => undefined } }));
    const fromHandler = await enqueue("post.sync", { postId: "pst_1" });
    const explicit = await enqueue("post.sync", { postId: "pst_2" }, { maxAttempts: 2 });
    const fallback = await enqueue("social.sync", { businessId: "biz_1" });
    expect((await jobById(fromHandler!))?.maxAttempts).toBe(7);
    expect((await jobById(explicit!))?.maxAttempts).toBe(2);
    expect((await jobById(fallback!))?.maxAttempts).toBe(3);
  });

  it("wakes the worker again after a transaction that added a job has committed", async () => {
    let wakes = 0;
    const stop = onWake(() => void (wakes += 1));
    try {
      const db = await getDb();
      await db.transaction(async (tx) => {
        await enqueue("lead.estimate", { leadId: "led_tx" }, {}, tx);
      });
      expect(wakes).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(wakes).toBeGreaterThanOrEqual(2);
    } finally {
      stop();
    }
  });

  it("fails loudly for unknown job types", async () => {
    setJobHandlerLoader(async () => ({}) as JobHandlers);
    const id = await enqueue("social.sync", { businessId: "biz_1" }, { maxAttempts: 1 });
    await drainJobs();
    const job = await jobById(id!);
    expect(job?.status).toBe("failed");
    expect(job?.lastError).toContain("No handler registered");
  });
});
