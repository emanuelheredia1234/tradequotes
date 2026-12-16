import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { getBusiness } from "@/server/businesses/service";
import { analyzePhotosJob, basicAnalysis } from "@/server/media/analyze";
import { saveImageAsset } from "@/server/media/assets";
import { createTenant, photo, useLocalStorage } from "../media/helpers";

let cleanup: () => Promise<void>;
beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
});
afterAll(async () => {
  await cleanup();
  await closeDb();
});

describe("photo analysis without AI", () => {
  it("labels every untagged photo, in several sets when there are many, and ticks the onboarding step", async () => {
    const { business } = await createTenant("Tagging Tile Co");
    const ids: string[] = [];
    for (let i = 0; i < 33; i++) {
      ids.push((await saveImageAsset({ businessId: business.id, kind: "work_photo", visibility: "public", data: await photo(400, 300) })).id);
    }

    const result = await analyzePhotosJob(business.id, []);

    expect(result.analyzed).toBe(33);
    const db = await getDb();
    const rows = await db.select().from(schema.assets).where(eq(schema.assets.businessId, business.id));
    for (const row of rows) {
      expect(row.analysis).not.toBeNull();
      expect(row.analysis!.focus.x).toBeGreaterThanOrEqual(0);
      expect(row.analysis!.focus.x).toBeLessThanOrEqual(1);
    }
    expect((await getBusiness(business.id))!.onboarding.completed).toContain("photos");
    // A second run finds nothing left to do.
    expect(await analyzePhotosJob(business.id, [])).toEqual({ analyzed: 0 });
  }, 60_000);

  it("gives a usable basic analysis for any decodable image", async () => {
    const analysis = await basicAnalysis(await photo(800, 600));
    expect(analysis.quality).toBeGreaterThanOrEqual(1);
    expect(analysis.quality).toBeLessThanOrEqual(5);
    expect(analysis.pairId).toBeNull();
  });
});
