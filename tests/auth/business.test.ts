import "./mocks";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { POST as createBusinessRoute } from "@/app/api/app/business/route";
import { registerUser } from "@/server/auth/accounts";
import { createSession } from "@/server/auth/session";
import { getPack } from "@/server/trades";
import { call, resetState } from "./helpers";

interface Created {
  redirect: string;
  business: { id: string; name: string; slug: string };
}

async function signedIn(email = "dana@example.com"): Promise<{ userId: string; session: string }> {
  const user = await registerUser({ name: "Dana Reyes", email, password: "correct horse battery" });
  return { userId: user.id, session: (await createSession(user.id)).token };
}

const create = (body: unknown, session?: string) => call<Created>(createBusinessRoute, "/api/app/business", body, { session });

beforeEach(resetState);
afterAll(closeDb);

describe("POST /api/app/business", () => {
  it("requires a session", async () => {
    expect((await create({ name: "Reyes Roofing" })).status).toBe(401);
  });

  it("creates the business with a starting price book and sends the user to onboarding", async () => {
    const { userId, session } = await signedIn();
    const res = await create({ name: "  Reyes Roofing ", tradeId: "general", timezone: "America/Chicago" }, session);
    expect(res.status).toBe(200);
    expect(res.data.redirect).toBe("/app/onboarding");

    const db = await getDb();
    const [business] = await db.select().from(schema.businesses).where(eq(schema.businesses.ownerUserId, userId));
    expect(business).toMatchObject({ id: res.data.business.id, name: "Reyes Roofing", slug: "reyes-roofing", tradeId: "general", timezone: "America/Chicago", websiteUrl: null, email: "dana@example.com" });

    const services = await db.select().from(schema.services).where(eq(schema.services.businessId, business.id));
    const packKeys = getPack("general").services.map((s) => s.key).sort();
    expect(packKeys.length).toBeGreaterThan(0);
    expect(services.map((s) => s.key).sort()).toEqual(packKeys);
    expect(services.every((s) => s.priceHighCents >= s.priceLowCents && s.priceLowCents >= 0)).toBe(true);
  });

  it("returns the existing business instead of creating a second one", async () => {
    const { userId, session } = await signedIn();
    const first = await create({ name: "Reyes Roofing" }, session);
    const second = await create({ name: "A Different Name", websiteUrl: "different.example.com" }, session);
    expect(second.status).toBe(200);
    expect(second.data).toEqual(first.data);

    const db = await getDb();
    const businesses = await db.select().from(schema.businesses).where(eq(schema.businesses.ownerUserId, userId));
    expect(businesses).toHaveLength(1);
    expect(businesses[0].name).toBe("Reyes Roofing");
    const services = await db.select().from(schema.services).where(eq(schema.services.businessId, businesses[0].id));
    // With no trade chosen the pack is picked from the business name, so compare against whichever was used.
    expect(services).toHaveLength(getPack(businesses[0].tradeId).services.length);
    expect(await db.select().from(schema.jobs)).toHaveLength(0);
  });

  it("creates one business when the form is submitted twice at once", async () => {
    const { userId, session } = await signedIn();
    const [a, b] = await Promise.all([create({ name: "Reyes Roofing" }, session), create({ name: "Reyes Roofing" }, session)]);
    expect(a.status).toBe(200);
    expect(b.data).toEqual(a.data);
    const db = await getDb();
    expect(await db.select().from(schema.businesses).where(eq(schema.businesses.ownerUserId, userId))).toHaveLength(1);
  });

  it("gives each user their own business", async () => {
    const dana = await signedIn("dana@example.com");
    const lee = await signedIn("lee@example.com");
    const a = await create({ name: "Summit Roofing" }, dana.session);
    const b = await create({ name: "Summit Roofing" }, lee.session);
    expect(a.data.business.id).not.toBe(b.data.business.id);
    // The public quote-page address must be unique even when two businesses share a name.
    expect(a.data.business.slug).toBe("summit-roofing");
    expect(b.data.business.slug).not.toBe(a.data.business.slug);
  });

  it("accepts a website typed without a scheme and queues one analysis of it", async () => {
    const { session } = await signedIn();
    const res = await create({ name: "Reyes Roofing", websiteUrl: " www.reyesroofing.com/about " }, session);
    const db = await getDb();
    const [business] = await db.select().from(schema.businesses).where(eq(schema.businesses.id, res.data.business.id));
    expect(business.websiteUrl).toBe("https://www.reyesroofing.com/about");

    const jobs = await db.select().from(schema.jobs);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      type: "business.analyze_website",
      payload: { businessId: business.id },
      dedupeKey: `analyze-site:${business.id}`,
      priority: 20,
      status: "queued",
    });
  });

  it("queues nothing when no website is given", async () => {
    const { session } = await signedIn();
    await create({ name: "Reyes Roofing", websiteUrl: "  " }, session);
    const db = await getDb();
    expect(await db.select().from(schema.jobs)).toHaveLength(0);
  });

  it.each([
    [{ name: "" }, "name"],
    [{ name: "Reyes Roofing", websiteUrl: "not a website" }, "websiteUrl"],
    [{ name: "Reyes Roofing", websiteUrl: "ftp://files.example.com" }, "websiteUrl"],
    [{ name: "Reyes Roofing", websiteUrl: "http://localhost" }, "websiteUrl"],
    [{ name: "Reyes Roofing", websiteUrl: "https://user:pass@example.com" }, "websiteUrl"],
    [{ name: "Reyes Roofing", tradeId: "astronaut" }, "tradeId"],
    [{ name: "Reyes Roofing", timezone: "Mars/Olympus_Mons" }, "timezone"],
  ])("rejects %j with an error on %s and creates nothing", async (body, field) => {
    const { session } = await signedIn();
    const res = await create(body, session);
    expect(res.status).toBe(400);
    expect(res.error?.fields?.[field]).toBeTruthy();
    const db = await getDb();
    expect(await db.select().from(schema.businesses)).toHaveLength(0);
  });
});
