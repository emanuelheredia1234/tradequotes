import { describe, expect, it } from "vitest";
import { HttpError } from "@/server/http/errors";
import { parseSection } from "@/server/settings/profile";
import { badgeRegionBlocker, type BusinessSectionData } from "@/lib/dto/settings";
import { runExclusive, valueAfterSave } from "@/components/settings/use-section-form";

const brand = (tagline: string) => ({ colors: { primary: "#1f3a4d", accent: "#e8703a", ink: "#0d1620", paper: "#f6f2ea" }, fontPair: "bold", tagline, tone: "friendly" });

function business(over: Partial<BusinessSectionData>): BusinessSectionData {
  return {
    name: "Golden Gate Remodeling",
    phone: "",
    email: "office@goldengate.example",
    websiteUrl: "",
    addressLine: "",
    city: "",
    region: "CA",
    postalCode: "",
    timezone: "America/Los_Angeles",
    tradeId: "kitchen-bath-remodeling",
    ownerName: "Ana",
    yearsInBusiness: null,
    licenseNumber: "",
    licensed: true,
    insured: true,
    serviceAreas: [],
    about: "",
    usps: [],
    badges: [],
    freeEstimates: false,
    emergencyService: false,
    ...over,
  };
}

describe("text cleaning keeps what languages and emoji need", () => {
  it("keeps zero-width joiners in emoji sequences", () => {
    const family = "\u{1F468}‍\u{1F469}‍\u{1F467} \u{1F3E0}";
    expect(parseSection("brand", brand(family)).tagline).toBe(family);
  });

  it("keeps the zero-width non-joiner Persian spelling needs, and right-to-left text", () => {
    expect(parseSection("brand", brand("می‌خواهم")).tagline).toBe("می‌خواهم");
    expect(parseSection("brand", brand("شركة البناء")).tagline).toBe("شركة البناء");
  });

  it("still removes bidi overrides, isolates, zero-width spaces and byte-order marks", () => {
    expect(parseSection("brand", brand("‮Acme⁦ Roofing⁩​﻿")).tagline).toBe("Acme Roofing");
  });
});

describe("California and the bonded badge", () => {
  it("names the rule only for California", () => {
    expect(badgeRegionBlocker("Bonded & Insured", "ca")).toMatch(/California/);
    expect(badgeRegionBlocker("Bonded & Insured", "OH")).toBeNull();
    expect(badgeRegionBlocker("Locally owned", "CA")).toBeNull();
  });

  it("refuses to save a bonded badge for a California business", () => {
    try {
      parseSection("business", business({ badges: ["Locally owned", "Licensed, bonded and insured"] }));
      throw new Error("expected a refusal");
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).fields?.["badges.1"]).toMatch(/California/);
    }
  });

  it("accepts it elsewhere", () => {
    expect(parseSection("business", business({ region: "NV", badges: ["Bonded"] })).badges).toEqual(["Bonded"]);
  });
});

describe("saving from the settings screens", () => {
  it("shows what was stored, unless the contractor kept typing while it saved", () => {
    const sent = { name: "acme" };
    const stored = { name: "Acme" };
    expect(valueAfterSave(sent, sent, stored)).toBe(stored);
    const typedSince = { name: "Acme Roofing" };
    expect(valueAfterSave(typedSince, sent, stored)).toBe(typedSince);
  });

  it("sends a section once when Save is pressed twice before the first answer", async () => {
    const flag = { current: false };
    let calls = 0;
    let release: () => void = () => {};
    const work = () =>
      new Promise<string>((resolve) => {
        calls += 1;
        release = () => resolve("saved");
      });
    const first = runExclusive(flag, work);
    const second = runExclusive(flag, work);
    expect(await second).toBeNull();
    release();
    expect(await first).toBe("saved");
    expect(calls).toBe(1);
    // Once it finished, the next save goes through again.
    const third = runExclusive(flag, async () => "again");
    expect(await third).toBe("again");
  });

  it("lets a new save run after a failed one", async () => {
    const flag = { current: false };
    await expect(runExclusive(flag, async () => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
    expect(await runExclusive(flag, async () => "ok")).toBe("ok");
  });
});
