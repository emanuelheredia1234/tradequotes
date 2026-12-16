import sharp from "sharp";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "@/server/db/client";
import { getBusiness, updateBusiness } from "@/server/businesses/service";
import { saveImageAsset } from "@/server/media/assets";
import { rateLimit, resetRateLimits } from "@/server/security/rate-limit";
import { QR_LABEL, bioLinks, formPlaceholders, renderQr, saveProfileSection, sectionData } from "@/server/settings/profile";
import { PATCH as patchProfile } from "@/app/api/app/settings/profile/route";
import { POST as brandPreview } from "@/app/api/app/settings/brand-preview/route";
import { GET as qrCode } from "@/app/api/app/share/qr/route";
import { PREVIEW_PHOTO_HEADER, type SectionData } from "@/lib/dto/settings";
import type { Business } from "@/server/db/schema";
import { bytes, createTenant, jsonOf, photo, send, useLocalStorage, type Tenant } from "./helpers";

let cleanup: () => Promise<void>;
let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
  acme = await createTenant("Acme Remodeling");
  rival = await createTenant("Rival Plumbing");
  // The rival has a work photo; Acme has none. Previews must only ever use the caller's own.
  await saveImageAsset({ businessId: rival.business.id, kind: "work_photo", visibility: "public", data: await photo(1200, 900) });
});

beforeEach(() => resetRateLimits());

afterAll(async () => {
  await closeDb();
  await cleanup();
});

async function fresh(tenant: Tenant): Promise<Business> {
  const business = await getBusiness(tenant.business.id);
  if (!business) throw new Error("business vanished");
  return business;
}

async function current(tenant: Tenant): Promise<SectionData> {
  return sectionData(await fresh(tenant));
}

const patch = (tenant: Tenant | null, body: unknown, opts: { origin?: string | null } = {}) =>
  send(patchProfile, "PATCH", "/api/app/settings/profile", body, { cookie: tenant?.cookie, ...opts });

describe("PATCH /api/app/settings/profile", () => {
  it("needs a signed-in contractor and a same-origin request", async () => {
    const data = (await current(acme)).form;
    expect((await patch(null, { section: "form", data })).status).toBe(401);
    expect((await patch(acme, { section: "form", data }, { origin: "https://evil.example" })).status).toBe(403);
  });

  it("saves the business section and answers with it as stored", async () => {
    const data = { ...(await current(acme)).business, phone: "6145550142", addressLine: "1 Main St", city: "Columbus", region: "oh", postalCode: "43215", serviceAreas: ["Columbus", "Dublin"] };
    const res = await patch(acme, { section: "business", data });
    expect(res.status).toBe(200);
    const body = await jsonOf<{ section: string; data: SectionData["business"] }>(res);
    expect(body.section).toBe("business");
    expect(body.data).toMatchObject({ phone: "(614) 555-0142", region: "OH", serviceAreas: ["Columbus", "Dublin"] });
    const stored = await fresh(acme);
    expect(stored).toMatchObject({ phone: "(614) 555-0142", addressLine: "1 Main St", city: "Columbus", region: "OH", postalCode: "43215" });
    expect(stored.profile.serviceAreas).toEqual(["Columbus", "Dublin"]);
  });

  it("reports field errors relative to the section's data", async () => {
    const data = { ...(await current(acme)).business, name: "<script>alert(1)</script>", websiteUrl: "javascript:alert(1)" };
    const res = await patch(acme, { section: "business", data });
    expect(res.status).toBe(400);
    const { error } = await jsonOf(res);
    expect(error?.fields).toMatchObject({ name: expect.stringMatching(/plain text/), websiteUrl: expect.stringMatching(/website address/) });
    expect((await fresh(acme)).name).toBe("Acme Remodeling");
  });

  it("refuses unknown sections and bodies that are not JSON objects", async () => {
    expect((await patch(acme, { section: "settings", data: {} })).status).toBe(400);
    expect((await patch(acme, { section: "form" })).status).toBe(400);
    expect((await patch(acme, { section: "form", data: (await current(acme)).form, extra: 1 })).status).toBe(400);
  });

  it("leaves every other section untouched", async () => {
    const before = await fresh(acme);
    const res = await patch(acme, { section: "offers", data: { offers: [{ title: "Free design consult", details: "", expires: null }] } });
    expect(res.status).toBe(200);
    const after = await fresh(acme);
    expect(after.profile.offers).toEqual([{ title: "Free design consult", details: "", expires: null }]);
    expect({ ...after.profile, offers: before.profile.offers }).toEqual(before.profile);
    expect(after.brand).toEqual(before.brand);
    expect(after.settings).toEqual(before.settings);
    expect(after.name).toBe(before.name);
  });

  it("keeps quote form options the screen does not offer", async () => {
    const business = await fresh(acme);
    await updateBusiness(acme.business.id, { settings: { ...business.settings, form: { ...business.settings.form, requireAddress: true } } });
    const res = await patch(acme, { section: "form", data: { headline: "Get your kitchen price", subhead: "", requirePhone: true, showGallery: false, showReviews: true, thankYou: "Thanks." } });
    expect(res.status).toBe(200);
    expect((await fresh(acme)).settings.form).toEqual({ headline: "Get your kitchen price", subhead: "", requirePhone: true, requireAddress: true, showGallery: false, showReviews: true, thankYou: "Thanks." });
  });

  it("merges sections saved at the same moment instead of overwriting one with the other", async () => {
    const base = await current(acme);
    const review = { author: "Karen M.", text: "They kept the house clean every day.", rating: 5, source: "google" };
    const saves = await Promise.all([
      patch(acme, { section: "reviews", data: { reviews: [review], rating: { value: 4.9, count: 87, source: "google" } } }),
      patch(acme, { section: "brand", data: { ...base.brand, tagline: "Done right" } }),
      patch(acme, { section: "notifications", data: { emails: ["crew@example.com"], newLead: true, newBooking: false } }),
      patch(acme, { section: "business", data: { ...base.business, ownerName: "Dana" } }),
      patch(acme, { section: "offers", data: { offers: [] } }),
    ]);
    expect(saves.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const after = await fresh(acme);
    expect(after.profile.reviews).toEqual([review]);
    expect(after.profile.rating).toEqual({ value: 4.9, count: 87, source: "google" });
    expect(after.profile.ownerName).toBe("Dana");
    expect(after.profile.offers).toEqual([]);
    expect(after.brand.tagline).toBe("Done right");
    expect(after.settings.notifications).toEqual({ emails: ["crew@example.com"], newLead: true, newBooking: false });
    expect(after.onboarding.completed).toContain("brand");
  });

  it("merges direct concurrent saves of the JSON columns too", async () => {
    const base = await current(rival);
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        i % 2
          ? saveProfileSection(rival.business.id, "reviews", { reviews: [{ author: `Reviewer ${i}`, text: "Good work.", rating: 5, source: "manual" }], rating: null })
          : saveProfileSection(rival.business.id, "business", { ...base.business, about: `About ${i}` }),
      ),
    );
    const after = await fresh(rival);
    expect(after.profile.reviews).toHaveLength(1);
    expect(after.profile.about).toMatch(/^About \d$/);
  });

  it("only ever changes the signed-in contractor's own business", async () => {
    const rivalBefore = await fresh(rival);
    const data = { ...(await current(acme)).business, name: "Acme Remodeling Co" };
    // Ids smuggled into the body are refused outright rather than ignored.
    expect((await patch(acme, { section: "business", data: { ...data, id: rival.business.id } })).status).toBe(400);
    expect((await patch(acme, { section: "business", data, businessId: rival.business.id })).status).toBe(400);
    expect((await patch(acme, { section: "business", data })).status).toBe(200);
    expect((await fresh(acme)).name).toBe("Acme Remodeling Co");
    const rivalAfter = await fresh(rival);
    expect(rivalAfter.name).toBe(rivalBefore.name);
    expect(rivalAfter.updatedAt.getTime()).toBe(rivalBefore.updatedAt.getTime());
  });

  it("is rate limited", async () => {
    const data = (await current(acme)).notifications;
    for (let i = 0; i < 120; i++) rateLimit("settings-profile", "198.51.100.20", { limit: 120, windowMs: 600_000 });
    const res = await patch(acme, { section: "notifications", data });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });
});

describe("POST /api/app/settings/brand-preview", () => {
  const brand = { colors: { primary: "#1f3a4d", accent: "#e8703a", ink: "#0d1620", paper: "#f6f2ea" }, fontPair: "bold", tagline: "Kitchens and baths" };
  const preview = (tenant: Tenant | null, body: unknown, opts: { origin?: string | null; ip?: string } = {}) =>
    send(brandPreview, "POST", "/api/app/settings/brand-preview", body, { cookie: tenant?.cookie, ...opts });

  /** Average colour of the whole image: enough to tell a red brand from a blue one. */
  async function mean(png: Buffer) {
    const { channels } = await sharp(png).stats();
    return { r: channels[0].mean, g: channels[1].mean, b: channels[2].mean };
  }

  it("needs a signed-in contractor and a same-origin request", async () => {
    expect((await preview(null, brand)).status).toBe(401);
    expect((await preview(acme, brand, { origin: "https://evil.example" })).status).toBe(403);
  });

  it("answers with an uncached PNG of a portrait ad, at most 1080 px wide", async () => {
    const res = await preview(acme, { ...brand, width: 4000 });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const meta = await sharp(await bytes(res)).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(1080);
    expect(meta.height).toBe(1350);

    const small = await sharp(await bytes(await preview(acme, { ...brand, width: 400 }))).metadata();
    expect([small.width, small.height]).toEqual([400, 500]);
  });

  it("renders the posted values, not the saved ones", async () => {
    const saved = (await fresh(acme)).brand;
    const red = await mean(await bytes(await preview(acme, { ...brand, colors: { ...brand.colors, primary: "#d01010", paper: "#ffeeee" }, width: 360 })));
    const blue = await mean(await bytes(await preview(acme, { ...brand, colors: { ...brand.colors, primary: "#1030d0", paper: "#eeeeff" }, width: 360 })));
    expect(red.r - red.b).toBeGreaterThan(blue.r - blue.b + 20);
    // A preview never saves anything.
    expect((await fresh(acme)).brand).toEqual(saved);
  });

  it("uses the caller's own work photo and nobody else's", async () => {
    const own = await preview(rival, { ...brand, width: 360 });
    expect(own.headers.get(PREVIEW_PHOTO_HEADER)).toBe("1");
    const other = await preview(acme, { ...brand, width: 360 });
    expect(other.status).toBe(200);
    expect(other.headers.get(PREVIEW_PHOTO_HEADER)).toBe("0");
  });

  it("validates the brand values", async () => {
    const res = await preview(acme, { ...brand, colors: { ...brand.colors, primary: "javascript:alert(1)" }, fontPair: "comic" });
    expect(res.status).toBe(400);
    expect(Object.keys((await jsonOf(res)).error?.fields ?? {}).sort()).toEqual(["colors.primary", "fontPair"]);
  });

  it("is rate limited per business, whichever address the requests come from", async () => {
    for (let i = 0; i < 120; i++) rateLimit("brand-preview-business", acme.business.id, { limit: 120, windowMs: 60_000 });
    const res = await preview(acme, { ...brand, width: 360 }, { ip: "192.0.2.99" });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another business is not affected.
    expect((await preview(rival, { ...brand, width: 360 }, { ip: "192.0.2.99" })).status).toBe(200);
  });

  it("skips the render when the browser already gave up on the request", async () => {
    const controller = new AbortController();
    controller.abort();
    const res = await send(brandPreview, "POST", "/api/app/settings/brand-preview", brand, { cookie: acme.cookie, signal: controller.signal });
    expect(res.status).toBe(204);
  });
});

describe("GET /api/app/share/qr", () => {
  const qr = (tenant: Tenant | null, query: string) => send(qrCode, "GET", `/api/app/share/qr${query}`, undefined, { cookie: tenant?.cookie, origin: null });

  async function qrLinks(businessId: string) {
    const db = await getDb();
    return db.select().from(schema.links).where(and(eq(schema.links.businessId, businessId), eq(schema.links.platform, "qr"), eq(schema.links.label, QR_LABEL)));
  }

  it("needs a signed-in contractor", async () => {
    expect((await qr(null, "?format=png")).status).toBe(401);
  });

  it("renders a print-sized PNG pointing at one permanent tracked link", async () => {
    const res = await qr(acme, "?format=png");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-disposition")).toBe('inline; filename="acme-remodeling-quote-qr.png"');
    const png = await bytes(res);
    expect((await sharp(png).metadata()).width).toBe(1200);

    const links = await qrLinks(acme.business.id);
    expect(links).toHaveLength(1);
    expect(png.equals((await renderQr(`http://localhost:5000/l/${links[0].code}`, "png")) as Buffer)).toBe(true);

    await qr(acme, "?format=png");
    expect(await qrLinks(acme.business.id)).toHaveLength(1);
  });

  it("renders SVG and offers it as a download", async () => {
    const res = await qr(acme, "?format=svg&download=1");
    expect(res.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="acme-remodeling-quote-qr.svg"');
    const svg = await res.text();
    expect(svg).toMatch(/^<svg[\s\S]*<\/svg>\s*$/);
    const [link] = await qrLinks(acme.business.id);
    expect(svg).toBe(await renderQr(`http://localhost:5000/l/${link.code}`, "svg"));
  });

  it("creates only one link when two downloads start at once", async () => {
    await Promise.all([qr(rival, "?format=svg"), qr(rival, "?format=png"), qr(rival, "?format=svg")]);
    expect(await qrLinks(rival.business.id)).toHaveLength(1);
  });

  it("gives each business its own link", async () => {
    const [mine] = await qrLinks(acme.business.id);
    const [theirs] = await qrLinks(rival.business.id);
    expect(mine.code).not.toBe(theirs.code);
    const svg = await (await qr(rival, "?format=svg")).text();
    expect(svg).toBe(await renderQr(`http://localhost:5000/l/${theirs.code}`, "svg"));
  });

  it("refuses unknown formats", async () => {
    expect((await qr(acme, "?format=gif")).status).toBe(400);
  });
});

describe("sharing helpers", () => {
  it("lists one permanent profile link per platform, connected accounts first", async () => {
    const business = await fresh(acme);
    const connected = { ...business, social: { ...business.social, accounts: [{ platform: "tiktok" as const, name: "acme", healthy: true }] } };
    const first = await bioLinks(connected);
    expect(first?.[0]?.platform).toBe("tiktok");
    expect(first?.length).toBe(10);
    expect(new Set(first?.map((l) => l.url)).size).toBe(10);
    const again = await bioLinks(business);
    expect(new Map(again?.map((l) => [l.platform, l.url]))).toEqual(new Map(first?.map((l) => [l.platform, l.url])));
  });

  it("shows the quote form's own defaults as placeholders", async () => {
    const business = await fresh(acme);
    const custom = { ...business, settings: { ...business.settings, form: { ...business.settings.form, headline: "Mine", subhead: "Also mine" } } };
    const placeholders = await formPlaceholders(custom);
    expect(placeholders.headline).not.toBe("Mine");
    expect(placeholders.headline.length).toBeGreaterThan(10);
    expect(placeholders.subhead).not.toBe("Also mine");
  });
});
