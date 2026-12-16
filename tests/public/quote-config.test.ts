import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { defaultSettings } from "@/lib/defaults";
import { contrast } from "@/lib/color";
import { closeDb, getDb, schema } from "@/server/db/client";
import { quoteFormConfig } from "@/server/businesses/public";
import { brandTheme } from "@/components/public/brand-theme";
import { resetEmailTables, seedBusiness } from "../email/fixtures";

beforeEach(resetEmailTables);

afterAll(async () => {
  await closeDb();
});

describe("quoteFormConfig", () => {
  it("passes the contractor's gallery, review and booking choices to the page", async () => {
    const settings = defaultSettings();
    settings.form.showGallery = false;
    settings.form.showReviews = true;
    settings.booking.enabled = false;
    const business = await seedBusiness({ settings });
    const config = await quoteFormConfig(business);
    expect(config).toMatchObject({ showGallery: false, showReviews: true, bookingEnabled: false });
  });

  it("reflects each business's own settings, never another's", async () => {
    const open = defaultSettings();
    open.booking.enabled = true;
    const closed = defaultSettings();
    closed.booking.enabled = false;
    const a = await seedBusiness({ settings: open });
    const b = await seedBusiness({ settings: closed, name: "Other Co" });
    const [configA, configB] = [await quoteFormConfig(a), await quoteFormConfig(b)];
    expect(configA.bookingEnabled).toBe(true);
    expect(configB.bookingEnabled).toBe(false);
    expect(configB.business.name).toBe("Other Co");
    expect(configB.consentText).toContain("Other Co");
    const db = await getDb();
    const [stored] = await db.select().from(schema.businesses).where(eq(schema.businesses.id, a.id));
    expect(stored.settings.booking.enabled).toBe(true);
  });
});

describe("brandTheme", () => {
  const WHITE = "#ffffff";
  it.each(["#1f3a4d", "#fffbe6", "#ffffff", "#000000", "#f5d90a", "#7f7f7f", "#00ff00", "not-a-colour"])("keeps %s readable", (primary) => {
    const theme = brandTheme({ primary });
    // Buttons stand out from the page and their text is readable on them.
    expect(contrast(theme.fill, WHITE)).toBeGreaterThanOrEqual(1.8);
    expect(contrast(theme.fill, theme.onFill)).toBeGreaterThanOrEqual(3);
    // Brand-coloured text on white meets WCAG AA.
    expect(contrast(theme.ink, WHITE)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("brandTheme text contrast", () => {
  const SUNKEN = "#f0ede5";
  it.each([
    ["#ffe94d", undefined],
    ["#ffffff", undefined],
    ["#ffffff", "#ffffff"],
    ["#000000", undefined],
    ["#7a1fa2", undefined],
    ["#7f7f7f", undefined],
    ["#00ff00", "#0b1220"],
  ])("keeps every brand-coloured text at 4.5:1 or more for %s (ink %s)", (primary, ink) => {
    const theme = brandTheme({ primary, ink });
    expect(contrast(theme.onFill, theme.fill)).toBeGreaterThanOrEqual(4.5);
    // Hovered buttons too: a hover shade toward the text colour used to drop mid-tone buttons below 4.5:1.
    expect(contrast(theme.onFill, theme.strong)).toBeGreaterThanOrEqual(4.5);
    for (const background of ["#ffffff", SUNKEN, theme.soft]) expect(contrast(theme.ink, background)).toBeGreaterThanOrEqual(4.5);
  });

  it("gives a white brand without a dark colour a solid dark button, not a grey one that looks disabled", () => {
    const theme = brandTheme({ primary: "#ffffff", ink: "#ffffff" });
    expect(contrast(theme.fill, "#ffffff")).toBeGreaterThanOrEqual(7);
  });
});

describe("brandTheme with a pale primary", () => {
  it("uses the brand's dark colour for buttons and keeps the pale one as the tint", () => {
    const theme = brandTheme({ primary: "#fff6b3", ink: "#1b2a3a" });
    expect(theme.fill).toBe("#1b2a3a");
    expect(theme.onFill).toBe("#ffffff");
    expect(contrast(theme.soft, "#ffffff")).toBeLessThan(1.3);
  });
});
