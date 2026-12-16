import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { resetRateLimits } from "@/server/security/rate-limit";
import * as variantRoute from "@/app/api/app/creatives/[id]/variant/route";
import { createTenant, useLocalStorage, type Tenant } from "../media/helpers";
import { addPhotos, creativeRow, readyCampaign, send } from "./helpers";

/** Runs between the render of a shape and its answer: stands in for an edit landing while the shape is drawn. */
const during = vi.hoisted(() => ({ hook: null as null | ((creativeId: string) => Promise<void>) }));

vi.mock("@/server/campaigns/render", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/campaigns/render")>();
  return {
    ...original,
    ensureVariant: async (...args: Parameters<typeof original.ensureVariant>) => {
      const asset = await original.ensureVariant(...args);
      await during.hook?.(args[0].id);
      return asset;
    },
  };
});

let cleanup: () => Promise<void>;
let acme: Tenant;

beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
  acme = await createTenant("Race Remodeling");
  await addPhotos(acme.business, 2);
}, 120_000);

afterAll(async () => {
  await closeDb();
  await cleanup();
});

describe("a shape rendered while the words change", () => {
  it("is neither shown nor kept, so the old words never replace the new ad", async () => {
    resetRateLimits();
    const { creatives } = await readyCampaign(acme.business, 1);
    const id = creatives[0].id;
    during.hook = async (creativeId) => {
      const db = await getDb();
      await db
        .update(schema.creatives)
        .set({ revision: sql`${schema.creatives.revision} + 1`, status: "queued" })
        .where(eq(schema.creatives.id, creativeId));
    };
    const res = await send(variantRoute.POST, "POST", `/api/app/creatives/${id}/variant?format=pin`, { cookie: acme.cookie, params: { id } });
    during.hook = null;
    expect(res.status).toBe(409);
    expect(res.error?.message).toMatch(/changed while this shape was being made/);
    expect((await creativeRow(id)).variants.pin).toBeUndefined();
  }, 60_000);
});
