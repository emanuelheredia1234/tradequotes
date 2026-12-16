import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Business, Link, Post } from "@/server/db/schema";
import { createLink, destinationFor, ensureBioLinks } from "@/server/links/service";
import { resetRateLimits } from "@/server/security/rate-limit";
import { GET, HEAD } from "@/app/l/[code]/route";
import { deferred } from "./deferred";
import { FACEBOOK_APP, INSTAGRAM_APP, LINKEDIN_APP, ORIGIN, SAFARI, TIKTOK_APP, createPost, createTenant, eventsOf, linkByCode, request } from "./helpers";

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  const { deferred: scope } = await import("./deferred");
  return { ...actual, after: scope.after };
});

let acme: Business;
let post: Post;
let postLink: Link;
let bioCode: string;

beforeAll(async () => {
  acme = await createTenant("Acme Roofing", { tradeId: "roofing", timezone: "America/Chicago" });
  post = await createPost(acme, { platforms: ["facebook"], publishedAt: new Date("2027-01-20T15:00:00Z"), angle: "proof" });
  postLink = await createLink({ businessId: acme.id, postId: post.id, platform: "facebook" });
  bioCode = (await ensureBioLinks(acme)).instagram.split("/l/")[1];
});

beforeEach(() => resetRateLimits());

afterAll(async () => {
  await closeDb();
});

interface Visit {
  userAgent?: string | null;
  method?: "GET" | "HEAD";
  ip?: string;
  headers?: Record<string, string>;
}

/** Follows a short link the way a browser would and waits for the work the server does after responding. */
async function follow(code: string, visit: Visit = {}): Promise<Response> {
  const headers: Record<string, string> = { "x-forwarded-for": visit.ip ?? "198.51.100.20", ...visit.headers };
  if (visit.userAgent !== null) headers["user-agent"] = visit.userAgent ?? SAFARI;
  const method = visit.method ?? "GET";
  const res = await (method === "HEAD" ? HEAD : GET)(request(`/l/${code}`, { method, headers }), { params: Promise.resolve({ code }) });
  await deferred.flush();
  return res;
}

async function clicksOf(code: string): Promise<{ counter: number; events: number }> {
  const link = await linkByCode(code);
  const events = (await eventsOf(acme.id)).filter((e) => e.type === "link_click" && e.linkCode === code);
  return { counter: link?.clicks ?? -1, events: events.length };
}

describe("GET /l/[code]", () => {
  it("redirects a post link to the quote page with the link code and UTM values", async () => {
    const res = await follow(postLink.code);

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe(`${ORIGIN}/q/${acme.slug}`);
    expect(Object.fromEntries(location.searchParams)).toEqual({
      src: postLink.code,
      utm_source: "facebook",
      utm_medium: "social",
      utm_campaign: "2027-01-roofing-proof",
      utm_content: "p" + post.id.toLowerCase(),
    });
    expect(await res.text()).toBe("");
  });

  it("redirects the profile link with the bio campaign", async () => {
    const res = await follow(bioCode);
    const link = await linkByCode(bioCode);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(destinationFor(link as Link, acme));
    expect(new URL(res.headers.get("location") ?? "").searchParams.get("utm_campaign")).toBe("bio");
  });

  it("is never cached and never indexed", async () => {
    const res = await follow(postLink.code);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
  });

  it("counts the click on the link and records one link_click event", async () => {
    const link = await createLink({ businessId: acme.id, postId: post.id, platform: "facebook" });

    await follow(link.code, { userAgent: FACEBOOK_APP });

    expect(await clicksOf(link.code)).toEqual({ counter: 1, events: 1 });
    const [event] = (await eventsOf(acme.id)).filter((e) => e.linkCode === link.code);
    expect(event).toMatchObject({
      businessId: acme.id,
      type: "link_click",
      leadId: null,
      visitorId: null,
      meta: { platform: "facebook", postId: post.id, inApp: "facebook", device: "mobile" },
    });
  });

  it("answers before the click is written", async () => {
    const link = await createLink({ businessId: acme.id, platform: "qr" });
    const res = await GET(request(`/l/${link.code}`, { headers: { "user-agent": SAFARI, "x-forwarded-for": "198.51.100.21" } }), { params: Promise.resolve({ code: link.code }) });

    expect(res.status).toBe(302);
    expect(deferred.scheduled).toBe(1);
    await deferred.flush();
    expect(await clicksOf(link.code)).toEqual({ counter: 1, events: 1 });
  });

  it("counts every real click, including several at once", async () => {
    const link = await createLink({ businessId: acme.id, platform: "website" });
    await Promise.all(Array.from({ length: 7 }, (_, i) => follow(link.code, { ip: `198.51.100.${30 + i}`, userAgent: i % 2 ? INSTAGRAM_APP : undefined })));
    expect(await clicksOf(link.code)).toEqual({ counter: 7, events: 7 });
  });

  it("notes a desktop visit and no in-app browser for an ordinary desktop browser", async () => {
    const link = await createLink({ businessId: acme.id, platform: "website" });
    await follow(link.code, { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" });
    const [event] = (await eventsOf(acme.id)).filter((e) => e.linkCode === link.code);
    expect(event.meta).toEqual({ platform: "website", postId: null, inApp: null, device: "desktop" });
  });

  it.each([
    ["Facebook's preview fetcher", "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"],
    ["Meta's crawler", "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)"],
    ["Twitterbot", "Twitterbot/1.0"],
    ["Slackbot", "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)"],
    ["Slack's image proxy", "Slack-ImgProxy (+https://api.slack.com/robots)"],
    ["WhatsApp", "WhatsApp/2.23.20.0"],
    ["Telegram", "TelegramBot (like TwitterBot)"],
    ["Discord", "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)"],
    ["LinkedIn's preview fetcher", "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)"],
    ["Pinterest's crawler", "Pinterest/0.2 (+http://www.pinterest.com/)"],
    ["iMessage previews", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0"],
    ["Googlebot", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"],
    ["Bingbot", "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)"],
    ["a generic crawler", "Mozilla/5.0 (compatible; SomeCrawler/3.1)"],
    ["headless Chrome", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36"],
    ["curl", "curl/8.5.0"],
    ["a script", "python-requests/2.32.3"],
    ["an uptime monitor", "Mozilla/5.0 (compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)"],
  ])("redirects %s without counting a click", async (_name, userAgent) => {
    const link = await createLink({ businessId: acme.id, platform: "facebook" });
    const res = await follow(link.code, { userAgent });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain(`/q/${acme.slug}?src=${link.code}`);
    expect(await clicksOf(link.code)).toEqual({ counter: 0, events: 0 });
  });

  it("does not count a request that sends no user agent", async () => {
    const link = await createLink({ businessId: acme.id, platform: "facebook" });
    const res = await follow(link.code, { userAgent: null });
    expect(res.status).toBe(302);
    expect(await clicksOf(link.code)).toEqual({ counter: 0, events: 0 });
  });

  it("does not count HEAD requests", async () => {
    const link = await createLink({ businessId: acme.id, platform: "facebook" });
    const res = await follow(link.code, { method: "HEAD" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain(`src=${link.code}`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await clicksOf(link.code)).toEqual({ counter: 0, events: 0 });
  });

  it("does not count a browser prefetching the link", async () => {
    const link = await createLink({ businessId: acme.id, platform: "facebook" });
    await follow(link.code, { headers: { "sec-purpose": "prefetch;prerender" } });
    await follow(link.code, { headers: { purpose: "prefetch" } });
    expect(await clicksOf(link.code)).toEqual({ counter: 0, events: 0 });
  });

  it("still counts people on phones whose model name contains 'bot'", async () => {
    const link = await createLink({ businessId: acme.id, platform: "facebook" });
    await follow(link.code, { userAgent: "Mozilla/5.0 (Linux; Android 13; CUBOT NOTE 21) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36" });
    expect(await clicksOf(link.code)).toEqual({ counter: 1, events: 1 });
  });

  it("sends unknown codes to the home page, uncached, and records nothing", async () => {
    const before = (await eventsOf(acme.id)).length;
    for (const code of ["zzzzzzz", "nope", "a", "x".repeat(300), "..%2f..%2fetc", "abc'--", "<script>"]) {
      const res = await follow(code);
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/");
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(deferred.scheduled).toBe(0);
    expect((await eventsOf(acme.id)).length).toBe(before);
  });

  it("follows a code typed in capitals", async () => {
    const link = await createLink({ businessId: acme.id, platform: "youtube", label: "end card" });
    const res = await follow(link.code.toUpperCase());
    expect(res.headers.get("location")).toContain(`src=${link.code}`);
    expect(await clicksOf(link.code)).toEqual({ counter: 1, events: 1 });
  });

  it("stops counting a flood from one address but keeps redirecting", async () => {
    const link = await createLink({ businessId: acme.id, platform: "facebook" });
    let last: Response | undefined;
    for (let i = 0; i < 65; i++) last = await follow(link.code, { ip: "203.0.113.99" });

    expect(last?.status).toBe(302);
    expect(last?.headers.get("location")).toContain(`src=${link.code}`);
    expect(await clicksOf(link.code)).toEqual({ counter: 60, events: 60 });

    // Someone else is unaffected.
    await follow(link.code, { ip: "203.0.113.100" });
    expect(await clicksOf(link.code)).toEqual({ counter: 61, events: 61 });
  });

  it("never credits one business's click to another", async () => {
    const rival = await createTenant("Rival Plumbing", { tradeId: "plumbing" });
    const theirs = await createLink({ businessId: rival.id, platform: "facebook" });
    const before = (await eventsOf(acme.id)).length;

    const res = await follow(theirs.code);

    expect(res.headers.get("location")).toContain(`/q/${rival.slug}?`);
    expect((await eventsOf(acme.id)).length).toBe(before);
    expect((await eventsOf(rival.id)).map((e) => [e.type, e.linkCode])).toEqual([["link_click", theirs.code]]);
  });

  it("does not count Facebook's in-app link prefetch or an old Firefox prefetch", async () => {
    const link = await createLink({ businessId: acme.id, platform: "facebook" });
    await follow(link.code, { userAgent: FACEBOOK_APP, headers: { "x-purpose": "preview" } });
    await follow(link.code, { headers: { "x-moz": "prefetch" } });
    expect(await clicksOf(link.code)).toEqual({ counter: 0, events: 0 });
  });

  it.each([
    ["Instagram on iPhone", INSTAGRAM_APP, "instagram"],
    [
      "Instagram on Android",
      "Mozilla/5.0 (Linux; Android 14; SM-S911B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36 Instagram 361.0.0.46.88 Android (34/14; 480dpi; 1080x2340; samsung; SM-S911B; dm1q; qcom; en_US; 674675155)",
      "instagram",
    ],
    ["Facebook on Android", FACEBOOK_APP, "facebook"],
    [
      "Facebook on iPhone",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B91 [FBAN/FBIOS;FBAV/492.0.0.71.107;FBBV/668384551;FBDV/iPhone16,2;FBMD/iPhone;FBSN/iOS;FBSV/18.1.1;FBSS/3;FBCR/;FBID/phone;FBLC/en_US;FBOP/80;FBRV/0;IABMV/1]",
      "facebook",
    ],
    [
      "Messenger on Android",
      "Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/489.0.0.50.106;]",
      "facebook",
    ],
    ["TikTok on iPhone", TIKTOK_APP, "tiktok"],
    [
      "TikTok on Android",
      "Mozilla/5.0 (Linux; Android 13; SM-A536E Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/119.0.6045.193 Mobile Safari/537.36 trill_370403 AppName/trill app_version/37.4.3 ByteLocale/en ByteFullLocale/en Region/US Spark/1.6.4.8-bugfix AppVersion/37.4.3 BytedanceWebview/d8a21c6",
      "tiktok",
    ],
    ["LinkedIn on iPhone", LINKEDIN_APP, "linkedin"],
    [
      "Threads on iPhone",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Barcelona 361.0.0.35.82 (iPhone15,3; iOS 18_1; en_US; en; scale=3.00; 1290x2796; 674117118) NW/3",
      null,
    ],
    ["Pinterest on iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [Pinterest/iOS]", null],
    ["Snapchat on iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Snapchat/13.20.0.37 (like Safari/8618.2.12.10.6, panda)", null],
    ["the Google app", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/345.0.689498118 Mobile/15E148 Safari/604.1", null],
    ["Samsung Internet", "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", null],
  ])("counts a person tapping the link inside %s", async (_name, userAgent, inApp) => {
    const link = await createLink({ businessId: acme.id, platform: "facebook" });
    await follow(link.code, { userAgent });
    expect(await clicksOf(link.code)).toEqual({ counter: 1, events: 1 });
    const [event] = (await eventsOf(acme.id)).filter((e) => e.linkCode === link.code);
    expect(event.meta).toMatchObject({ inApp, device: "mobile" });
  });

  it("keeps counter and events equal under a burst of simultaneous clicks", async () => {
    const link = await createLink({ businessId: acme.id, platform: "tiktok" });
    await Promise.all(Array.from({ length: 40 }, (_, i) => follow(link.code, { ip: `198.51.100.${100 + i}`, userAgent: TIKTOK_APP })));
    expect(await clicksOf(link.code)).toEqual({ counter: 40, events: 40 });
  });

  it("reads the database once before answering and writes only afterwards", async () => {
    const link = await createLink({ businessId: acme.id, postId: post.id, platform: "facebook" });
    const db = await getDb();
    const select = vi.spyOn(db, "select");
    const execute = vi.spyOn(db, "execute");
    const insert = vi.spyOn(db, "insert");
    const update = vi.spyOn(db, "update");
    try {
      const res = await GET(request(`/l/${link.code}`, { headers: { "user-agent": SAFARI, "x-forwarded-for": "198.51.100.90" } }), { params: Promise.resolve({ code: link.code }) });
      expect(res.status).toBe(302);
      expect(select).toHaveBeenCalledTimes(1);
      expect(execute).not.toHaveBeenCalled();
      expect(insert).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      await deferred.flush();
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
    expect(await clicksOf(link.code)).toEqual({ counter: 1, events: 1 });
  });

  it("never leaves this site, whatever the stored slug or the code looks like", async () => {
    const db = await getDb();
    const odd = await createTenant("Odd Slug Siding");
    const link = await createLink({ businessId: odd.id, platform: "facebook" });
    for (const slug of ["../../api/admin", "@evil.example", "x/../../../evil", "%2f%2fevil.example", "a?next=https://evil.example", "A B"]) {
      await db.update(schema.businesses).set({ slug }).where(eq(schema.businesses.id, odd.id));
      const res = await follow(link.code, { userAgent: "curl/8.5.0" });
      expect(res.headers.get("location")).toBe(`${ORIGIN}/`);
    }
    for (const code of ["//evil.example", "https:%2f%2fevil.example", "\\evil.example", "%0d%0aLocation:%20https://evil.example"]) {
      const res = await follow(code, { userAgent: "curl/8.5.0" });
      expect(res.headers.get("location")).toBe("/");
    }
    // A real link always lands on this site's quote page.
    const res = await follow(postLink.code, { userAgent: "curl/8.5.0" });
    const location = new URL(res.headers.get("location") ?? "");
    expect([location.origin, location.pathname]).toEqual([ORIGIN, `/q/${acme.slug}`]);
  });
});
