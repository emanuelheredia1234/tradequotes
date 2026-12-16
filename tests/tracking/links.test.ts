import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { newLinkCode } from "@/lib/ids";
import { PLATFORM_ORDER } from "@/lib/labels";
import type { Business, Link } from "@/server/db/schema";
import { createLink, destinationFor, ensureBioLinks, resolveSource, shortUrl, type LinkPlatform } from "@/server/links/service";
import { FACEBOOK_APP, INSTAGRAM_APP, LINKEDIN_APP, ORIGIN, SAFARI, TIKTOK_APP, createPost, createTenant, linkByCode } from "./helpers";

vi.mock("@/lib/ids", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ids")>();
  return { ...actual, newLinkCode: vi.fn(actual.newLinkCode) };
});

const HOUR = 3_600_000;
let acme: Business;
let rival: Business;

beforeAll(async () => {
  acme = await createTenant("Acme Roofing", { tradeId: "roofing", timezone: "America/Chicago" });
  rival = await createTenant("Rival Plumbing", { tradeId: "plumbing" });
});

beforeEach(() => {
  vi.mocked(newLinkCode).mockClear();
});

afterAll(async () => {
  await closeDb();
});

async function linkCount(businessId: string): Promise<number> {
  const db = await getDb();
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.links).where(eq(schema.links.businessId, businessId));
  return row.n;
}

describe("createLink", () => {
  it("stores a link with a 7-character code from the no-look-alike alphabet", async () => {
    const link = await createLink({ businessId: acme.id, platform: "facebook", postId: "pst_x", label: "  first comment  " });
    expect(link.code).toMatch(/^[a-hjkmnp-z2-9]{7}$/);
    expect(link).toMatchObject({ businessId: acme.id, platform: "facebook", postId: "pst_x", label: "first comment", clicks: 0 });
    expect(await linkByCode(link.code)).toEqual(link);
  });

  it("defaults to a post-less link with no platform and an empty label", async () => {
    const link = await createLink({ businessId: acme.id });
    expect(link).toMatchObject({ postId: null, platform: null, label: "" });
  });

  it("gives every link its own code", async () => {
    const links = await Promise.all(Array.from({ length: 150 }, () => createLink({ businessId: acme.id, platform: "qr" })));
    expect(new Set(links.map((l) => l.code)).size).toBe(150);
  });

  it("draws a new code when the first ones are taken, leaving the existing link alone", async () => {
    const taken = await createLink({ businessId: rival.id, platform: "x", label: "theirs" });
    vi.mocked(newLinkCode).mockClear();
    vi.mocked(newLinkCode).mockReturnValueOnce(taken.code).mockReturnValueOnce(taken.code);

    const link = await createLink({ businessId: acme.id, platform: "instagram" });

    expect(newLinkCode).toHaveBeenCalledTimes(3);
    expect(link.code).not.toBe(taken.code);
    expect(await linkByCode(taken.code)).toEqual(taken);
  });

  it("keeps the caller's transaction usable after a clash", async () => {
    const taken = await createLink({ businessId: rival.id });
    vi.mocked(newLinkCode).mockReturnValueOnce(taken.code);
    const db = await getDb();

    const link = await db.transaction(async (tx) => {
      const created = await createLink({ businessId: acme.id, label: "in-transaction" }, tx);
      // In Postgres any statement after an error inside a transaction fails; this one must not.
      await tx.update(schema.links).set({ label: "still-working" }).where(eq(schema.links.code, created.code));
      return created;
    });

    expect((await linkByCode(link.code))?.label).toBe("still-working");
  });

  it("gives up rather than loop forever when no free code turns up", async () => {
    const taken = await createLink({ businessId: rival.id });
    const before = await linkCount(acme.id);
    vi.mocked(newLinkCode).mockReturnValue(taken.code);
    try {
      await expect(createLink({ businessId: acme.id })).rejects.toThrow(/link code/);
    } finally {
      vi.mocked(newLinkCode).mockReset();
      const actual = await vi.importActual<typeof import("@/lib/ids")>("@/lib/ids");
      vi.mocked(newLinkCode).mockImplementation(actual.newLinkCode);
    }
    expect(await linkCount(acme.id)).toBe(before);
  });
});

describe("ensureBioLinks", () => {
  it("creates one permanent profile link per platform and returns full short URLs", async () => {
    const fresh = await createTenant("Bio Builders");
    const urls = await ensureBioLinks(fresh);

    expect(Object.keys(urls).sort()).toEqual([...PLATFORM_ORDER].sort());
    const db = await getDb();
    const rows = await db.select().from(schema.links).where(eq(schema.links.businessId, fresh.id));
    expect(rows).toHaveLength(PLATFORM_ORDER.length);
    for (const row of rows) {
      expect(row).toMatchObject({ postId: null, label: "bio" });
      expect(urls[row.platform as keyof typeof urls]).toBe(`${ORIGIN}/l/${row.code}`);
    }
  });

  it("returns the same links on every later call", async () => {
    const fresh = await createTenant("Steady Siding");
    const first = await ensureBioLinks(fresh);
    const second = await ensureBioLinks(fresh);
    expect(second).toEqual(first);
    expect(await linkCount(fresh.id)).toBe(PLATFORM_ORDER.length);
  });

  it("does not create duplicates when called several times at once", async () => {
    const fresh = await createTenant("Hasty Heating");
    const results = await Promise.all([ensureBioLinks(fresh), ensureBioLinks(fresh), ensureBioLinks(fresh), ensureBioLinks(fresh)]);
    for (const result of results) expect(result).toEqual(results[0]);
    expect(await linkCount(fresh.id)).toBe(PLATFORM_ORDER.length);
  });

  it("fills in only what is missing and keeps an existing profile link", async () => {
    const fresh = await createTenant("Partial Paving");
    const existing = await createLink({ businessId: fresh.id, platform: "tiktok", label: "bio" });
    // A post link on the same platform is not a profile link.
    await createLink({ businessId: fresh.id, platform: "tiktok", postId: "pst_other", label: "bio" });

    const urls = await ensureBioLinks(fresh);

    expect(urls.tiktok).toBe(shortUrl(existing.code));
    const db = await getDb();
    const bio = await db
      .select()
      .from(schema.links)
      .where(and(eq(schema.links.businessId, fresh.id), eq(schema.links.label, "bio"), sql`${schema.links.postId} is null`));
    expect(bio).toHaveLength(PLATFORM_ORDER.length);
  });

  it("keeps each business's links separate", async () => {
    const a = await ensureBioLinks(await createTenant("North Fencing"));
    const b = await ensureBioLinks(await createTenant("South Fencing"));
    expect(new Set([...Object.values(a), ...Object.values(b)]).size).toBe(PLATFORM_ORDER.length * 2);
  });
});

describe("shortUrl", () => {
  it("is the public origin plus /l/<code>", () => {
    expect(shortUrl("k7m2xqa")).toBe(`${ORIGIN}/l/k7m2xqa`);
  });
});

describe("destinationFor", () => {
  const createdAt = new Date("2027-01-15T18:00:00Z");
  const link = (over: Partial<Link>): Link => ({ code: "k7m2xqa", businessId: "biz_1", postId: null, platform: null, label: "", clicks: 0, createdAt, ...over });
  const business = { slug: "acme-roofing", tradeId: "roofing", timezone: "America/Chicago" };
  const post = { id: "pst_AbC123xyZ", publishedAt: new Date("2027-01-20T15:00:00Z"), scheduledAt: null, createdAt, angle: "before_after" };

  function parts(url: string): { base: string; query: Record<string, string> } {
    const parsed = new URL(url);
    return { base: parsed.origin + parsed.pathname, query: Object.fromEntries(parsed.searchParams) };
  }

  it.each(["facebook", "instagram", "tiktok", "youtube", "linkedin", "x", "threads", "pinterest", "bluesky"] as const)("tags a %s post link as organic social with the post as content", (platform) => {
    const { base, query } = parts(destinationFor(link({ platform, postId: post.id }), business, post));
    expect(base).toBe(`${ORIGIN}/q/acme-roofing`);
    expect(query).toEqual({
      src: "k7m2xqa",
      utm_source: platform,
      utm_medium: "social",
      utm_campaign: "2027-01-roofing-before_after",
      utm_content: "ppst_abc123xyz",
    });
  });

  it.each(["facebook", "instagram", "tiktok", "youtube"] as const)("tags the %s profile link as bio", (platform) => {
    const { query } = parts(destinationFor(link({ platform, label: "bio" }), business));
    expect(query).toEqual({ src: "k7m2xqa", utm_source: platform, utm_medium: "social", utm_campaign: "bio", utm_content: "bio" });
  });

  it("tags a Google Business Profile post as google / organic", () => {
    const { query } = parts(destinationFor(link({ platform: "google_business", postId: post.id }), business, post));
    expect(query).toEqual({ src: "k7m2xqa", utm_source: "google", utm_medium: "organic", utm_campaign: "gbp-post", utm_content: "ppst_abc123xyz" });
  });

  it("tags the Google Business Profile website link as google / organic / bio", () => {
    const { query } = parts(destinationFor(link({ platform: "google_business", label: "bio" }), business));
    expect(query).toEqual({ src: "k7m2xqa", utm_source: "google", utm_medium: "organic", utm_campaign: "bio", utm_content: "bio" });
  });

  it("tags email links with the email medium and the email's purpose as campaign", () => {
    const { query } = parts(destinationFor(link({ platform: "email", label: "Followup 2" }), business));
    expect(query).toEqual({ src: "k7m2xqa", utm_source: "tradequotes", utm_medium: "email", utm_campaign: "followup-2", utm_content: "followup-2" });
  });

  it.each([
    ["qr", "Truck door", { utm_source: "qr", utm_medium: "offline", utm_campaign: "truck-door", utm_content: "truck-door" }],
    ["website", "", { utm_source: "website", utm_medium: "referral", utm_campaign: "website", utm_content: "link" }],
    [null, "", { utm_source: "tradequotes", utm_medium: "link", utm_campaign: "link", utm_content: "link" }],
  ] as const)("tags a %s link", (platform, label, expected) => {
    const { query } = parts(destinationFor(link({ platform, label }), business));
    expect(query).toEqual({ src: "k7m2xqa", ...expected });
  });

  it("names the campaign by the month the post went out in the business time zone", () => {
    // 03:00 UTC on February 1st is still January 31st in Chicago.
    const late = { ...post, publishedAt: new Date("2027-02-01T03:00:00Z") };
    expect(parts(destinationFor(link({ platform: "facebook", postId: post.id }), business, late)).query.utm_campaign).toBe("2027-01-roofing-before_after");
    expect(parts(destinationFor(link({ platform: "facebook", postId: post.id }), { ...business, timezone: "UTC" }, late)).query.utm_campaign).toBe("2027-02-roofing-before_after");
  });

  it("falls back to the schedule, then to the link's own date, and leaves out an unknown angle", () => {
    const scheduled = { id: post.id, publishedAt: null, scheduledAt: new Date("2027-03-10T15:00:00Z") };
    expect(parts(destinationFor(link({ platform: "instagram", postId: post.id }), business, scheduled)).query.utm_campaign).toBe("2027-03-roofing");
    expect(parts(destinationFor(link({ platform: "instagram", postId: post.id }), business)).query).toMatchObject({ utm_campaign: "2027-01-roofing", utm_content: "ppst_abc123xyz" });
  });

  it("survives a time zone it does not know", () => {
    const { query } = parts(destinationFor(link({ platform: "facebook", postId: post.id }), { ...business, timezone: "Mars/Olympus" }, post));
    expect(query.utm_campaign).toBe("2027-01-roofing-before_after");
  });

  it("produces lowercase values only, whatever the inputs look like", () => {
    const url = destinationFor(link({ platform: "facebook", postId: "pst_MiXeDCaSe", label: "Spring SALE!" }), { ...business, tradeId: "HVAC" }, { ...post, id: "pst_MiXeDCaSe", angle: "Pain_Point" });
    const { query } = parts(url);
    for (const value of Object.values(query)) expect(value).toBe(value.toLowerCase());
    expect(query.utm_campaign).toBe("2027-01-hvac-pain_point");
    // An organic link must never look paid to GA4.
    expect(query.utm_medium).not.toMatch(/cp|ppc|paid/);
  });

  it("sends the visitor home rather than anywhere a malformed slug would lead", () => {
    for (const slug of ["../../api/admin", "@evil.example", "x/../y", "a?next=//evil.example", "Acme Roofing", ""]) {
      expect(destinationFor(link({ platform: "facebook" }), { ...business, slug })).toBe(`${ORIGIN}/`);
    }
  });

  it("never lets contact details from a label into the URL", () => {
    for (const label of ["jane.doe@example.com", "call 512-555-0142", "Jane <jane@example.com>"]) {
      const url = destinationFor(link({ platform: "qr", label }), business);
      expect(url).not.toMatch(/jane|example|512|555|0142/i);
      expect(parts(url).query).toMatchObject({ utm_campaign: "qr", utm_content: "link" });
    }
  });
});

describe("resolveSource", () => {
  const now = new Date("2027-01-20T12:00:00Z");
  const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);
  const NONE = { code: null, platform: null, postId: null, utmSource: null, utmMedium: null, utmCampaign: null, utmContent: null, referrer: null, inApp: null, confidence: null };

  it("returns an empty source for a visitor who brought nothing", async () => {
    expect(await resolveSource(acme, {}, now)).toEqual(NONE);
    expect(await resolveSource(acme, { code: null, utm: {}, referrer: null, userAgent: SAFARI }, now)).toEqual(NONE);
  });

  it("attributes exactly when the code is a post link of this business", async () => {
    const post = await createPost(acme, { platforms: ["facebook"], publishedAt: ago(200) });
    const link = await createLink({ businessId: acme.id, postId: post.id, platform: "facebook" });

    const source = await resolveSource(acme, { code: link.code, utm: { source: "facebook", medium: "social", campaign: "2027-01-roofing-before_after", content: "p" + post.id.toLowerCase() } }, now);

    expect(source).toEqual({
      ...NONE,
      code: link.code,
      platform: "facebook",
      postId: post.id,
      confidence: "exact",
      utmSource: "facebook",
      utmMedium: "social",
      utmCampaign: "2027-01-roofing-before_after",
      utmContent: "p" + post.id.toLowerCase(),
    });
  });

  it("accepts a code typed in capitals with stray spaces", async () => {
    const post = await createPost(acme, { platforms: ["linkedin"], publishedAt: ago(5) });
    const link = await createLink({ businessId: acme.id, postId: post.id, platform: "linkedin" });
    const source = await resolveSource(acme, { code: `  ${link.code.toUpperCase()} ` }, now);
    expect(source).toMatchObject({ code: link.code, postId: post.id, confidence: "exact" });
  });

  it("trusts the link, not the UTM values, about where the visitor came from", async () => {
    const post = await createPost(acme, { platforms: ["pinterest"], publishedAt: ago(5) });
    const link = await createLink({ businessId: acme.id, postId: post.id, platform: "pinterest" });
    const source = await resolveSource(acme, { code: link.code, utm: { source: "tiktok", content: "psomeone-elses-post" } }, now);
    expect(source).toMatchObject({ platform: "pinterest", postId: post.id, confidence: "exact", utmSource: "tiktok" });
  });

  describe("profile links", () => {
    let studio: Business;
    let bio: Record<string, string>;
    const codeOf = (url: string) => url.split("/l/")[1];

    beforeAll(async () => {
      studio = await createTenant("Modeled Masonry");
      bio = await ensureBioLinks(studio);
    });

    it("models the visit onto the latest post on that platform from the previous 72 hours", async () => {
      await createPost(studio, { platforms: ["instagram"], publishedAt: ago(60) });
      const latest = await createPost(studio, { platforms: ["instagram", "facebook"], publishedAt: ago(10) });
      // Newer, but on another platform.
      await createPost(studio, { platforms: ["facebook"], publishedAt: ago(2) });

      const source = await resolveSource(studio, { code: codeOf(bio.instagram) }, now);

      expect(source).toMatchObject({ code: codeOf(bio.instagram), platform: "instagram", postId: latest.id, confidence: "modeled" });
    });

    it("names the platform but no post when nothing went out in the last 72 hours", async () => {
      await createPost(studio, { platforms: ["tiktok"], publishedAt: ago(72.5) });
      const source = await resolveSource(studio, { code: codeOf(bio.tiktok) }, now);
      expect(source).toMatchObject({ code: codeOf(bio.tiktok), platform: "tiktok", postId: null, confidence: null });
    });

    it("counts a post from just inside the window", async () => {
      const edge = await createPost(studio, { platforms: ["youtube"], publishedAt: ago(71.9) });
      expect(await resolveSource(studio, { code: codeOf(bio.youtube) }, now)).toMatchObject({ postId: edge.id, confidence: "modeled" });
    });

    it("ignores drafts, scheduled, failed and simulated posts, and posts from after the visit", async () => {
      await createPost(studio, { platforms: ["threads"], publishedAt: null, status: "draft" });
      await createPost(studio, { platforms: ["threads"], publishedAt: null, status: "scheduled" });
      await createPost(studio, { platforms: ["threads"], publishedAt: ago(1), status: "failed" });
      await createPost(studio, { platforms: ["threads"], publishedAt: ago(1), simulated: true });
      await createPost(studio, { platforms: ["threads"], publishedAt: ago(-3) });
      expect(await resolveSource(studio, { code: codeOf(bio.threads) }, now)).toMatchObject({ platform: "threads", postId: null, confidence: null });
    });

    it("skips a partly published post on the platform where it failed", async () => {
      const db = await getDb();
      const earlier = await createPost(studio, { platforms: ["x"], publishedAt: ago(30) });
      const partial = await createPost(studio, { platforms: ["x", "bluesky"], publishedAt: ago(4), status: "partial" });
      await db.insert(schema.postTargets).values([
        { postId: partial.id, platform: "x", businessId: studio.id, status: "failed", mediaGroup: "portrait" },
        { postId: partial.id, platform: "bluesky", businessId: studio.id, status: "published", mediaGroup: "portrait", publishedAt: ago(3) },
      ]);

      expect(await resolveSource(studio, { code: codeOf(bio.x) }, now)).toMatchObject({ postId: earlier.id, confidence: "modeled" });
      expect(await resolveSource(studio, { code: codeOf(bio.bluesky) }, now)).toMatchObject({ postId: partial.id, confidence: "modeled" });
    });

    it("never models onto another business's post", async () => {
      const other = await createTenant("Other Masonry");
      await createPost(other, { platforms: ["pinterest"], publishedAt: ago(1) });
      expect(await resolveSource(studio, { code: codeOf(bio.pinterest) }, now)).toMatchObject({ platform: "pinterest", postId: null, confidence: null });
    });
  });

  it("ignores a code that belongs to another business", async () => {
    const theirPost = await createPost(rival, { platforms: ["facebook"], publishedAt: ago(1) });
    const theirPostLink = await createLink({ businessId: rival.id, postId: theirPost.id, platform: "facebook" });
    const theirBio = await ensureBioLinks(rival);

    expect(await resolveSource(acme, { code: theirPostLink.code }, now)).toEqual(NONE);
    expect(await resolveSource(acme, { code: theirBio.facebook.split("/l/")[1] }, now)).toEqual(NONE);
  });

  it("does not credit a post of another business through one's own link", async () => {
    const theirPost = await createPost(rival, { platforms: ["facebook"], publishedAt: ago(1) });
    const crossed = await createLink({ businessId: acme.id, postId: theirPost.id, platform: "facebook" });
    expect(await resolveSource(acme, { code: crossed.code }, now)).toMatchObject({ code: crossed.code, platform: "facebook", postId: null, confidence: null });
  });

  it("ignores unknown and malformed codes", async () => {
    for (const code of ["zzzzzzz", "", "a", "x".repeat(500), "abc'; drop table links; --", "../../etc", "<script>", "abc def"]) {
      expect(await resolveSource(acme, { code }, now)).toEqual(NONE);
    }
  });

  it("reads UTM values under either naming and falls back to them for the platform", async () => {
    const short = await resolveSource(acme, { utm: { source: "Instagram", medium: "Social", campaign: "Bio", content: "Bio" } }, now);
    expect(short).toEqual({ ...NONE, platform: "instagram", utmSource: "instagram", utmMedium: "social", utmCampaign: "bio", utmContent: "bio" });

    const long = await resolveSource(acme, { utm: { utm_source: "google", utm_medium: "organic", utm_campaign: "gbp-post" } }, now);
    expect(long).toMatchObject({ platform: "google_business", utmSource: "google", utmMedium: "organic", utmCampaign: "gbp-post" });

    expect(await resolveSource(acme, { utm: { source: "tradequotes", medium: "email", campaign: "followup-2" } }, now)).toMatchObject({ platform: "email" });
    expect(await resolveSource(acme, { utm: { source: "nextdoor", medium: "social" } }, now)).toMatchObject({ platform: null, utmSource: "nextdoor" });
  });

  it("defuses hostile UTM values", async () => {
    const source = await resolveSource(
      acme,
      {
        utm: {
          source: '<script>alert("x")</script>',
          medium: "so\u0000ci\nal\u001b[31m",
          campaign: "a".repeat(5000),
          content: "Robert'); DROP TABLE leads;--",
        },
      },
      now,
    );
    expect(source.utmSource).toBe("script-alert-x-script");
    expect(source.utmMedium).toBe("so-ci-al-31m");
    expect(source.utmCampaign).toBe("a".repeat(100));
    expect(source.utmContent).toBe("robert-drop-table-leads");
    for (const value of [source.utmSource, source.utmMedium, source.utmCampaign, source.utmContent]) {
      expect(value).toMatch(/^[a-z0-9_.-]+$/);
    }
    expect(source.platform).toBeNull();
  });

  it("drops UTM values that are empty, not text, or carry an email address", async () => {
    const utm = { source: "   ", medium: "%%%", campaign: "jane.doe@example.com", content: 42 as unknown as string };
    expect(await resolveSource(acme, { utm }, now)).toEqual(NONE);
  });

  it("drops UTM values that carry a phone number", async () => {
    const source = await resolveSource(acme, { utm: { source: "facebook", campaign: "call-512-555-0142", content: "5125550142", medium: "social" } }, now);
    expect(source).toMatchObject({ utmSource: "facebook", utmMedium: "social", utmCampaign: null, utmContent: null });
    // Our own campaign names, with a month in them, are not phone numbers.
    expect((await resolveSource(acme, { utm: { campaign: "2027-01-roofing-before_after" } }, now)).utmCampaign).toBe("2027-01-roofing-before_after");
  });

  it("keeps only the origin and path of the referrer", async () => {
    const referrer = async (value: string) => (await resolveSource(acme, { referrer: value }, now)).referrer;

    expect(await referrer("https://www.facebook.com/acme/posts/123?fbclid=IwAR0secret&ref=share#comments")).toBe("https://www.facebook.com/acme/posts/123");
    expect(await referrer("https://user:hunter2@Example.COM:8443/a/b?token=abc")).toBe("https://example.com:8443/a/b");
    expect(await referrer("https://l.instagram.com/")).toBe("https://l.instagram.com/");
    expect(await referrer("  https://www.google.com/search?q=roofer+near+me\n")).toBe("https://www.google.com/search");
  });

  it("refuses referrers that are not web addresses and trims ones that could identify someone", async () => {
    const referrer = async (value: string) => (await resolveSource(acme, { referrer: value }, now)).referrer;

    for (const bad of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "android-app://com.google.android.gm", "not a url", "", "//", "\u0000\u0001"]) {
      expect(await referrer(bad)).toBeNull();
    }
    expect(await referrer("https://mail.example.com/u/jane.doe@example.com/inbox")).toBe("https://mail.example.com");
    expect(await referrer("https://mail.example.com/u/jane.doe%40example.com/inbox")).toBe("https://mail.example.com");
    expect(await referrer("https://example.com/" + "a".repeat(5000))).toBe("https://example.com");
    expect(await referrer("https://" + "a".repeat(300) + ".example.com/")).toBeNull();
    const cleaned = await referrer("https://exa\tmple.com/pa\nth?x=1");
    expect(cleaned).toBe("https://example.com/path");
  });

  it.each([
    ["facebook", FACEBOOK_APP],
    ["facebook", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 [FBAN/FBIOS;FBAV/489.0.0.50.105;FBBV/1;]"],
    ["instagram", INSTAGRAM_APP],
    ["tiktok", TIKTOK_APP],
    ["tiktok", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36 trill_370400 BytedanceWebview/d8a21c6"],
    ["tiktok", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile Safari/537.36 TikTok 37.4.0"],
    ["linkedin", LINKEDIN_APP],
  ])("detects the %s in-app browser", async (family, userAgent) => {
    const source = await resolveSource(acme, { userAgent }, now);
    expect(source.inApp).toBe(family);
    // With no link and no UTM values, the app the visitor is inside is the best statement of where they came from.
    expect(source).toMatchObject({ platform: family, postId: null, confidence: null });
  });

  it("reports no in-app browser for ordinary browsers", async () => {
    for (const userAgent of [SAFARI, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "", null]) {
      expect((await resolveSource(acme, { userAgent }, now)).inApp).toBeNull();
    }
  });

  it("stores nothing that could not be shown on the dashboard as is", async () => {
    const post = await createPost(acme, { platforms: ["instagram"], publishedAt: ago(1) });
    const link = await createLink({ businessId: acme.id, postId: post.id, platform: "instagram" });
    const source = await resolveSource(
      acme,
      { code: link.code, utm: { source: "<b>instagram</b>" }, referrer: "https://l.instagram.com/?u=https%3A%2F%2Fexample.com&e=AT0secret", userAgent: INSTAGRAM_APP },
      now,
    );
    expect(JSON.stringify(source)).not.toMatch(/[<>]|secret|%3A/);
    expect(source).toMatchObject({ platform: "instagram", inApp: "instagram", referrer: "https://l.instagram.com/", confidence: "exact" });
  });
});

describe("link platform type", () => {
  it("accepts every surface a tracked link can be placed on", async () => {
    const surfaces: LinkPlatform[] = [...PLATFORM_ORDER, "email", "qr", "website"];
    const links = await Promise.all(surfaces.map((platform) => createLink({ businessId: rival.id, platform })));
    expect(links.map((l) => l.platform)).toEqual(surfaces);
  });
});
