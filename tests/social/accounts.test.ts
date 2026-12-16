import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/server/db/client";
import { getBusiness } from "@/server/businesses/service";
import { setSocialClient } from "@/server/social/client";
import { connectUrl, ensureProfile, profileUsername, publishablePlatforms, resetPlanCache, setTargets, syncSocialAccounts } from "@/server/social/accounts";
import { FakeClient, connectedProfile } from "./fake-client";
import { accounts, createTenant } from "./helpers";

let fake: FakeClient;

beforeEach(() => {
  fake = new FakeClient();
  setSocialClient(fake);
  resetPlanCache();
});

afterAll(async () => {
  setSocialClient(null);
  await closeDb();
});

describe("profiles", () => {
  it("derive a stable name of lowercase letters, digits and underscores from the business id", () => {
    const name = profileUsername("biz_AbC123");
    expect(name).toMatch(/^[a-z0-9_]+$/);
    expect(name).toBe(profileUsername("biz_AbC123"));
    expect(name).not.toBe(profileUsername("biz_AbC124"));
    expect(name).not.toContain("abc123");
  });

  it("are created on first use and remembered", async () => {
    const { business } = await createTenant("Acme", { profile: null });
    const name = await ensureProfile(business);
    expect(fake.profilesCreated).toEqual([name]);
    expect((await getBusiness(business.id))?.social.profile).toBe(name);
    const again = await getBusiness(business.id);
    if (!again) throw new Error("missing");
    await ensureProfile(again);
    expect(fake.profilesCreated).toHaveLength(1);
  });
});

describe("connect link", () => {
  it("returns to our settings page and offers every platform, or just the one asked for", async () => {
    const { business } = await createTenant("Acme Roofing", { profile: null });
    const url = await connectUrl(business);
    expect(url).toBe("https://connect.example.com/?token=secret-jwt");
    const [all] = fake.connectInputs;
    expect(all.redirectUrl).toBe("http://localhost:5000/app/settings/social?connected=1");
    expect(all.platforms).toContain("google_business");
    expect(all.description).toContain("Acme Roofing");
    // The logo is only sent when the provider can load it from the internet.
    expect(all.logoUrl).toBeNull();
    const fresh = await getBusiness(business.id);
    if (!fresh) throw new Error("missing");
    await connectUrl(fresh, { platform: "pinterest" });
    expect(fake.connectInputs[1].platforms).toEqual(["pinterest"]);
    expect(fake.connectInputs[1].title).toBe("Connect Pinterest");
  });
});

describe("sync", () => {
  it("maps accounts and reconnect state, and pins the only Facebook Page and Google location", async () => {
    const { business } = await createTenant("Acme");
    fake.profile = connectedProfile([{ platform: "facebook" }, { platform: "google_business" }, { platform: "instagram", reauth: true }, { platform: "pinterest" }]);
    fake.facebookPages = { options: [{ id: "page-1", name: "Acme", pictureUrl: null }], selectedId: null };
    fake.googleLocations = { options: [{ id: "locations/9", name: "Acme Austin", pictureUrl: null }], selectedId: null };
    fake.pinterestBoards = { options: [{ id: "b1", name: "Roofs" }, { id: "b2", name: "Gutters" }].map((b) => ({ ...b, pictureUrl: null })), selectedId: null };

    await syncSocialAccounts(business.id);
    const fresh = await getBusiness(business.id);
    expect(fresh?.social.accounts.map((a) => [a.platform, a.healthy, a.name])).toEqual([
      ["facebook", true, "@facebook_handle"],
      ["instagram", false, "@instagram_handle"],
      ["google_business", true, "@google_business_handle"],
      ["pinterest", true, "@pinterest_handle"],
    ]);
    expect(fresh?.social.targets).toEqual({ facebookPageId: "page-1", googleBusinessLocationId: "locations/9" });
    expect(fresh?.social.syncedAt).toBeTruthy();
    expect(fresh?.onboarding.completed).toContain("social");
    expect(fake.pins.map((p) => [p.platform, p.id])).toEqual([
      ["facebook", "page-1"],
      ["google_business", "locations/9"],
    ]);

    // Two boards: the contractor chooses, and only ids from the list are accepted.
    if (!fresh) throw new Error("missing");
    await expect(setTargets(fresh, { pinterestBoardId: "b-other" })).rejects.toMatchObject({ status: 400 });
    const social = await setTargets(fresh, { pinterestBoardId: "b2" });
    expect(social.targets.pinterestBoardId).toBe("b2");
  });

  it("keeps a Page the contractor picked on the provider's page", async () => {
    const { business } = await createTenant("Acme", { targets: { facebookPageId: "old" } });
    fake.profile = connectedProfile([{ platform: "facebook" }]);
    fake.facebookPages = { options: [{ id: "p1", name: "A", pictureUrl: null }, { id: "p2", name: "B", pictureUrl: null }], selectedId: "p2" };
    await syncSocialAccounts(business.id);
    expect((await getBusiness(business.id))?.social.targets).toEqual({ facebookPageId: "p2" });
    expect(fake.pins).toEqual([]);
  });

  it("forgets a profile the provider no longer has", async () => {
    const { business } = await createTenant("Acme", { accounts: accounts(["facebook"]) });
    fake.profile = null;
    expect(await syncSocialAccounts(business.id)).toMatchObject({ profileMissing: true });
    expect((await getBusiness(business.id))?.social).toMatchObject({ profile: null, accounts: [] });
  });
});

describe("what can be published where", () => {
  it("explains every platform that cannot take the ad", async () => {
    const { business } = await createTenant("Acme", {
      accounts: accounts(["facebook", "instagram", "pinterest", "tiktok", "google_business"], ["instagram"]),
      targets: { googleBusinessLocationId: "locations/1" },
    });
    fake.account = { ...fake.account, plan: "Free", tier: "free" };
    const image = Object.fromEntries((await publishablePlatforms(business, "image")).map((p) => [p.platform, p]));
    expect(image.facebook).toMatchObject({ publishable: false, reason: "needs_destination" });
    expect(image.instagram).toMatchObject({ publishable: false, reason: "needs_reconnect" });
    expect(image.pinterest).toMatchObject({ publishable: false, reason: "needs_destination" });
    expect(image.tiktok).toMatchObject({ publishable: false, reason: "plan" });
    expect(image.google_business).toMatchObject({ publishable: true });
    expect(image.youtube).toMatchObject({ publishable: false, reason: "not_supported" });
    expect(image.linkedin).toMatchObject({ publishable: false, reason: "not_connected" });
    const video = Object.fromEntries((await publishablePlatforms(business, "video")).map((p) => [p.platform, p]));
    expect(video.google_business).toMatchObject({ publishable: false, reason: "not_supported" });
    for (const entry of Object.values(image)) if (!entry.publishable) expect(entry.message).toBeTruthy();
  });
});
