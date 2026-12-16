import { describe, expect, it } from "vitest";
import { defaultProfile } from "@/lib/defaults";
import { PLATFORMS } from "@/lib/labels";
import type { CreativeCopy, SocialPlatform } from "@/lib/types";
import { TEXT_LIMITS, composeTexts, measure } from "@/server/social/captions";
import { SOCIAL_PLATFORMS } from "@/server/social/types";

/**
 * Property checks over random copy: whatever a contractor or the copywriter
 * produces (very long text, hundreds of hashtags, emoji, CJK, phone numbers,
 * emails, URLs, handles), every field we send stays within the platform's
 * documented limit and the Google Business text never carries contact
 * details. Seeded, so a failure reproduces.
 */

/** mulberry32: small, fast, deterministic. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ["roof", "deck", "kitchen", "Austin", "repair", "shingles", "flashing", "storm-damaged", "Réparation", "toiture", "屋根", "修理", "🏠", "🔨👷‍♀️", "ok", "a", "3.5", "squares", "and", "clean", "site"];
const CONTACT = ["call 512-555-0199", "(512) 555 0199", "+1 512.555.0199", "5125550199", "bob@acme.com", "visit acmeroofing.com", "https://acme.example/quote", "www.acme.com", "@acmeroofing", "+44 20 7946 0958"];

function pick<T>(random: () => number, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)];
}

function sentence(random: () => number): string {
  const words = Array.from({ length: 1 + Math.floor(random() * 25) }, () => (random() < 0.08 ? pick(random, CONTACT) : pick(random, WORDS)));
  if (random() < 0.05) words.push("x".repeat(50 + Math.floor(random() * 400)));
  return words.join(" ") + pick(random, [".", "!", "?", "", "…"]);
}

function text(random: () => number, maxSentences: number): string {
  const count = Math.floor(random() * maxSentences);
  return Array.from({ length: count }, () => sentence(random)).join(random() < 0.2 ? "\n\n" : " ");
}

function randomCopy(random: () => number): CreativeCopy {
  return {
    caption: text(random, 200),
    shortCaption: text(random, 30),
    title: text(random, 6),
    hashtags: Array.from({ length: Math.floor(random() * 80) }, () => pick(random, WORDS) + (random() < 0.3 ? "x".repeat(Math.floor(random() * 120)) : "")),
    altText: text(random, 40),
  };
}

type Limit = { max: number; unit: Parameters<typeof measure>[1] };

function limitsFor(kind: "image" | "video", platforms: readonly SocialPlatform[]): Record<string, Limit> {
  return {
    instagram_description: TEXT_LIMITS.instagram,
    instagram_alt_text: TEXT_LIMITS.altText,
    facebook_description: TEXT_LIMITS.facebook,
    facebook_title: kind === "video" ? TEXT_LIMITS.facebookReelTitle : TEXT_LIMITS.facebook,
    facebook_first_comment: TEXT_LIMITS.facebookComment,
    facebook_alt_text: TEXT_LIMITS.altText,
    linkedin_description: TEXT_LIMITS.linkedin,
    linkedin_title: TEXT_LIMITS.linkedinTitle,
    linkedin_alt_text: TEXT_LIMITS.altText,
    threads_title: TEXT_LIMITS.threads,
    threads_alt_text: TEXT_LIMITS.altText,
    bluesky_title: TEXT_LIMITS.bluesky,
    bluesky_alt_text: TEXT_LIMITS.altText,
    x_title: TEXT_LIMITS.x,
    x_alt_text: TEXT_LIMITS.altText,
    pinterest_title: TEXT_LIMITS.pinterestTitle,
    pinterest_description: TEXT_LIMITS.pinterestDescription,
    pinterest_alt_text: TEXT_LIMITS.pinterestAltText,
    tiktok_title: kind === "video" ? TEXT_LIMITS.tiktokVideo : TEXT_LIMITS.tiktokPhotoTitle,
    tiktok_description: TEXT_LIMITS.tiktokPhotoDescription,
    youtube_title: TEXT_LIMITS.youtubeTitle,
    youtube_description: TEXT_LIMITS.youtubeDescription,
    // The generic title is the Google Business post when that platform is in the request, else a short fallback.
    title: platforms.includes("google_business") ? TEXT_LIMITS.googleBusiness : TEXT_LIMITS.genericTitle,
  };
}

/** Independent of the implementation's own patterns, and broader: any run of seven or more digits counts as a phone number. */
const PHONE_LIKE = /(?:\d[\s().+-]*){7,}/;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const HANDLE_LIKE = /(?:^|\s)@[\w.]{2,}/;
const URL_LIKE = /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|example)\b/i;

const RUNS = 400;

describe("captions over random copy", () => {
  it("every field of every platform stays within its documented limit", () => {
    const random = rng(20261216);
    for (let run = 0; run < RUNS; run++) {
      const kind = random() < 0.5 ? "image" : "video";
      const offered = SOCIAL_PLATFORMS.filter((p) => PLATFORMS[p][kind]);
      const platforms = offered.filter(() => random() < 0.6);
      if (!platforms.length) continue;
      const links = Object.fromEntries(platforms.map((p) => [p, `https://tq.example/l/${p}${run}`]));
      const business = {
        profile: { ...defaultProfile(), licenseNumber: random() < 0.5 ? `RC${Math.floor(random() * 99999)}` : null, freeEstimates: random() < 0.5 },
        region: random() < 0.3 ? "CA" : "TX",
      };
      const copy = randomCopy(random);
      const caption = random() < 0.3 ? text(random, 300) : null;
      const { fields, lists } = composeTexts({ business, copy, kind, links, bioLinks: links, platforms, caption });
      const limits = limitsFor(kind, platforms);

      for (const [field, value] of Object.entries(fields)) {
        const limit = limits[field];
        if (!limit) continue;
        expect(measure(value, limit.unit), `run ${run}: ${field} (${kind}, ${platforms.join(",")})`).toBeLessThanOrEqual(limit.max);
      }
      const tags = lists["tags[]"] ?? [];
      expect(tags.length, `run ${run}: YouTube tag count`).toBeLessThanOrEqual(15);
      expect(tags.join(",").length, `run ${run}: YouTube tags total`).toBeLessThanOrEqual(500);
      if (fields.instagram_description) expect((fields.instagram_description.match(/#/g) ?? []).length, `run ${run}: Instagram hashtags`).toBeLessThanOrEqual(30);
    }
  });

  it("the Google Business text never carries a phone number, email, handle, URL or hashtag", () => {
    const random = rng(7);
    for (let run = 0; run < RUNS; run++) {
      // The licence field is free text: some contractors type their phone, email or site into it.
      const licence = random() < 0.4 ? `RC${Math.floor(random() * 99999)}` : random() < 0.5 ? pick(random, CONTACT) : null;
      const business = { profile: { ...defaultProfile(), licenseNumber: licence }, region: "TX" };
      const copy = randomCopy(random);
      const { fields } = composeTexts({ business, copy, kind: "image", links: { google_business: "https://tq.example/l/g1" }, bioLinks: {}, platforms: ["google_business"] });
      // A bare licence line ("Lic. #RC123", or a run of digits) is a required fixed line, not contact details.
      const post = fields.title.replace(/(?:CA )?Lic\. #[A-Za-z0-9]+$/, "");
      for (const [name, pattern] of [
        ["phone", PHONE_LIKE],
        ["email", EMAIL_LIKE],
        ["handle", HANDLE_LIKE],
        ["url", URL_LIKE],
        ["hashtag", /(?:^|\s)#\w/],
      ] as const) {
        expect(pattern.test(post), `run ${run}: ${name} in ${JSON.stringify(post)}`).toBe(false);
      }
    }
  });
});
