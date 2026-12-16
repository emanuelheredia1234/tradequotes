import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { POST as retryRoute } from "@/app/api/admin/jobs/[id]/retry/route";
import { GET as statusRoute } from "@/app/api/admin/status/route";
import type { SystemStatus } from "@/components/admin/types";
import { redact } from "@/server/admin/redact";
import { closeDb, getDb, schema } from "@/server/db/client";
import { resetEnvCache } from "@/server/env";
import { newId, newToken } from "@/lib/ids";
import { createTenant, createUser, useLocalStorage } from "../media/helpers";
import { request, resetAll } from "./helpers";

const SECRETS = { UPLOAD_POST_API_KEY: "upk-live-0123456789abcdef", RESEND_API_KEY: "re_live_ABCDEFGHIJKLMNOPQRSTUV" };
const CUSTOMER = { email: "homeowner.private@example.org", phone: "(312) 555-0187" };

let cleanup: () => Promise<void>;
beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
});
beforeEach(resetAll);
afterEach(() => {
  for (const key of Object.keys(SECRETS)) delete process.env[key];
  resetEnvCache();
});
afterAll(async () => {
  await cleanup();
  await closeDb();
});

async function failedJob(businessId: string | null, error: string, dedupeKey: string | null = null) {
  const db = await getDb();
  const id = newId("job");
  await db.insert(schema.jobs).values({ id, type: "business.analyze_website", payload: { businessId: businessId ?? "biz_missing" }, status: "failed", attempts: 2, maxAttempts: 2, lastError: error, finishedAt: new Date(), businessId, dedupeKey });
  return id;
}

describe("admin routes", () => {
  it("refuse contractors who are not operators, and visitors", async () => {
    const t = await createTenant("Not An Admin Roofing");
    const jobId = await failedJob(t.business.id, "boom");
    expect((await request(statusRoute, { path: "/api/admin/status", cookie: t.cookie })).status).toBe(403);
    expect((await request(retryRoute, { method: "POST", path: `/api/admin/jobs/${jobId}/retry`, cookie: t.cookie, params: { id: jobId } })).status).toBe(403);
    expect((await request(statusRoute, { path: "/api/admin/status" })).status).toBe(401);
    const db = await getDb();
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
    expect(job.status).toBe("failed");
  });

  it("show the system without secrets or customer contact details", async () => {
    Object.assign(process.env, SECRETS);
    resetEnvCache();
    const admin = await createUser({ isAdmin: true });
    const t = await createTenant("Status Siding");
    const db = await getDb();
    const leadId = newId("led");
    await db.insert(schema.leads).values({ id: leadId, businessId: t.business.id, publicToken: newToken(), name: "Private Person", email: CUSTOMER.email, phone: "3125550187", serviceName: "Siding" });
    await db.insert(schema.emails).values({
      id: newId("eml"),
      businessId: t.business.id,
      leadId,
      kind: "estimate_ready",
      toEmail: CUSTOMER.email,
      fromEmail: "quotes@example.com",
      subject: "Your siding estimate",
      html: "<p>Secret body</p>",
      text: "Secret body",
      status: "failed",
      error: `550 mailbox ${CUSTOMER.email} unavailable`,
    });
    await failedJob(t.business.id, `could not reach https://example.com/e/${newToken(24)} for ${CUSTOMER.email} at ${CUSTOMER.phone}`);

    const reply = await request<SystemStatus>(statusRoute, { path: "/api/admin/status", cookie: admin.cookie });
    expect(reply.status).toBe(200);
    const s = reply.data;
    expect(s.database.tables.find((x) => x.table === "leads")?.rows).toBe(1);
    expect(s.features.find((f) => f.key === "publishing")).toMatchObject({ live: true });
    expect(s.features.find((f) => f.key === "ai")).toMatchObject({ live: false, enableWith: expect.arrayContaining(["ANTHROPIC_API_KEY"]) });
    expect(s.features.find((f) => f.key === "database")?.live).toBe(false);
    expect(s.failedJobs).toHaveLength(1);
    expect(s.failedJobs[0].error).toBe("could not reach [link] for [email] at [number]");
    expect(s.emailFailures).toEqual([expect.objectContaining({ kind: "estimate_ready", error: "550 mailbox [email] unavailable" })]);
    expect(s.businesses.find((b) => b.id === t.business.id)).toMatchObject({ requests: 1, photos: 0, posts: 0 });
    expect(s.jobs).toEqual([expect.objectContaining({ type: "business.analyze_website", failed: 1 })]);

    for (const secret of Object.values(SECRETS)) expect(reply.text).not.toContain(secret);
    for (const value of [CUSTOMER.email, "3125550187", CUSTOMER.phone, "Private Person", "Secret body", "Your siding estimate", t.user.email]) {
      expect(reply.text).not.toContain(value);
    }
  });

  it("retry a failed job once, and only a failed one", async () => {
    const admin = await createUser({ isAdmin: true });
    const jobId = await failedJob(null, "temporary failure");
    const ok = await request<{ job: { id: string } }>(retryRoute, { method: "POST", path: `/api/admin/jobs/${jobId}/retry`, cookie: admin.cookie, params: { id: jobId } });
    expect(ok.status).toBe(200);
    expect(ok.data.job.id).toBe(jobId);
    const db = await getDb();
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
    expect(job.status).not.toBe("failed");
    expect(job.attempts).toBeLessThanOrEqual(1);

    const again = await request(retryRoute, { method: "POST", path: `/api/admin/jobs/${jobId}/retry`, cookie: admin.cookie, params: { id: jobId } });
    expect(again.status).toBe(409);
    const [still] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
    expect(still.attempts).toBeLessThanOrEqual(1);
    const missing = await request(retryRoute, { method: "POST", path: "/api/admin/jobs/job_nope/retry", cookie: admin.cookie, params: { id: "job_nope" } });
    expect(missing.status).toBe(404);
  });

  it("will not retry a job whose work is already queued again", async () => {
    const admin = await createUser({ isAdmin: true });
    const jobId = await failedJob(null, "x", "same-work");
    const db = await getDb();
    await db.insert(schema.jobs).values({ id: newId("job"), type: "business.analyze_website", payload: { businessId: "biz_missing" }, status: "queued", runAt: new Date(Date.now() + 3_600_000), dedupeKey: "same-work" });
    const reply = await request(retryRoute, { method: "POST", path: `/api/admin/jobs/${jobId}/retry`, cookie: admin.cookie, params: { id: jobId } });
    expect(reply.status).toBe(409);
  });
});

describe("redact", () => {
  it("hides addresses, links, numbers and tokens", () => {
    expect(redact("to jo@ex.com via https://a.b/c?t=1 call 312.555.0187 key sk_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456")).toBe("to [email] via [link] call [number] key [hidden]");
    expect(redact(null)).toBe("No error message was recorded.");
  });
});
