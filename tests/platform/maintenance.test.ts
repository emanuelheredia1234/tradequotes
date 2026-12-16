import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { newId } from "@/lib/ids";
import { closeDb, getDb, schema } from "@/server/db/client";
import { resetEnvCache } from "@/server/env";
import { clientIp } from "@/server/http/route";
import { runDailyMaintenance, scheduleMaintenance } from "@/server/maintenance";
import { saveDraftPhoto, saveImageAsset } from "@/server/media/assets";
import { createTenant, photo, useLocalStorage } from "../media/helpers";

let cleanup: () => Promise<void>;
const DAY = 86_400_000;

beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
});

beforeEach(async () => {
  const db = await getDb();
  await db.delete(schema.jobs);
});

afterAll(async () => {
  await cleanup();
  await closeDb();
});

async function age(table: "assets" | "jobs", id: string, ms: number, column: "created_at" | "finished_at" = "created_at"): Promise<void> {
  const db = await getDb();
  const when = new Date(Date.now() - ms);
  if (table === "assets") await db.update(schema.assets).set({ createdAt: when }).where(eq(schema.assets.id, id));
  else if (column === "finished_at") await db.update(schema.jobs).set({ finishedAt: when }).where(eq(schema.jobs.id, id));
}

describe("daily maintenance", () => {
  it("removes abandoned draft photos but keeps recent drafts, claimed photos and work photos", async () => {
    const { business } = await createTenant("Maintenance Roofing");
    const abandoned = await saveDraftPhoto({ businessId: business.id, draftKey: "draft-key-abandoned-0001", data: await photo() });
    const recent = await saveDraftPhoto({ businessId: business.id, draftKey: "draft-key-recent-000001", data: await photo() });
    const work = await saveImageAsset({ businessId: business.id, kind: "work_photo", visibility: "public", data: await photo() });
    await age("assets", abandoned.id, 3 * DAY);
    await age("assets", work.id, 30 * DAY);

    const result = await runDailyMaintenance();

    expect(result.draftPhotos).toBe(1);
    const db = await getDb();
    const left = (await db.select({ id: schema.assets.id }).from(schema.assets)).map((a) => a.id);
    expect(left).not.toContain(abandoned.id);
    expect(left).toEqual(expect.arrayContaining([recent.id, work.id]));
  });

  it("trims old job records and schedules exactly one run for the next day", async () => {
    const db = await getDb();
    const [old] = await db
      .insert(schema.jobs)
      .values({ id: newId("job"), type: "email.send", payload: { emailId: "eml_old" }, status: "succeeded", finishedAt: new Date() })
      .returning();
    const [fresh] = await db
      .insert(schema.jobs)
      .values({ id: newId("job"), type: "email.send", payload: { emailId: "eml_new" }, status: "succeeded", finishedAt: new Date() })
      .returning();
    await age("jobs", old.id, 20 * DAY, "finished_at");

    const result = await runDailyMaintenance();
    await runDailyMaintenance();

    expect(result.jobs).toBe(1);
    const remaining = await db.select().from(schema.jobs);
    expect(remaining.map((j) => j.id)).toContain(fresh.id);
    const scheduled = remaining.filter((j) => j.type === "maintenance.daily" && j.status === "queued");
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].runAt.getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
  });

  it("scheduling at start-up twice on the same day queues one run", async () => {
    await scheduleMaintenance();
    await scheduleMaintenance();
    const db = await getDb();
    const queued = await db.select().from(schema.jobs).where(eq(schema.jobs.type, "maintenance.daily"));
    expect(queued).toHaveLength(1);
  });
});

describe("clientIp", () => {
  const request = (forwardedFor: string) => new NextRequest("http://localhost:5000/", { headers: { "x-forwarded-for": forwardedFor } });

  it("uses the first address when no proxy count is configured", () => {
    delete process.env.TRUSTED_PROXY_HOPS;
    resetEnvCache();
    expect(clientIp(request("203.0.113.9, 10.0.0.1"))).toBe("203.0.113.9");
  });

  it("ignores addresses a visitor added in front when the proxy count is set", () => {
    process.env.TRUSTED_PROXY_HOPS = "2";
    resetEnvCache();
    // Forged by the client, then appended by two proxies: visitor address, edge proxy address.
    expect(clientIp(request("1.2.3.4, 198.51.100.23, 10.1.2.3"))).toBe("198.51.100.23");
    expect(clientIp(request("198.51.100.23"))).toBe("198.51.100.23");
    delete process.env.TRUSTED_PROXY_HOPS;
    resetEnvCache();
  });
});
