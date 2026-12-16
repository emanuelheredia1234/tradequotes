import { describe, expect, it } from "vitest";
import { defaultProfile } from "@/lib/defaults";
import type { CreativeCopy, SocialPlatform } from "@/lib/types";
import { PLATFORM_ORDER } from "@/lib/labels";
import { TEXT_LIMITS, assemble, composeTexts, measure, normaliseHashtags, trimToFit, withoutContactDetails, withoutUrls } from "@/server/social/captions";

const business = (overrides: { licenseNumber?: string; freeEstimates?: boolean; region?: string | null } = {}) => ({
  profile: { ...defaultProfile(), licenseNumber: overrides.licenseNumber ?? null, freeEstimates: overrides.freeEstimates ?? true },
  region: overrides.region ?? "TX",
});

const copy: CreativeCopy = {
  caption: "We replaced this storm-damaged roof in two days. Architectural shingles, new flashing and a clean site at the end. Call 512-555-0199 or visit acmeroofing.com for details.",
  shortCaption: "Storm-damaged roof replaced in two days.",
  title: "Roof replacement in Austin",
  hashtags: ["roofing", "#RoofReplacement", "Austin TX", "roofing", "shower", "storm damage", "newroof", "contractor", "homeimprovement", "atx", "roofer", "shingles"],
  altText: "A finished grey shingle roof on a two-storey house",
};

const links = Object.fromEntries(PLATFORM_ORDER.map((p) => [p, `http://localhost:5000/l/${p.slice(0, 4)}123`])) as Record<SocialPlatform, string>;
const bioLinks = Object.fromEntries(PLATFORM_ORDER.map((p) => [p, `http://localhost:5000/l/bio${p.slice(0, 3)}`]));

const URL_LIKE = /https?:\/\/|\b[a-z0-9-]+\.(com|net|org)\b/i;

describe("composeTexts link placement", () => {
  const image = composeTexts({ business: business(), copy, kind: "image", links, bioLinks });
  const video = composeTexts({ business: business(), copy, kind: "video", links, bioLinks });

  it("Instagram, TikTok and YouTube say 'link in bio' and carry no URL", () => {
    expect(image.fields.instagram_description).toContain("link in our bio");
    expect(image.fields.instagram_description).not.toMatch(URL_LIKE);
    expect(video.fields.tiktok_title).toContain("link in our bio");
    expect(video.fields.tiktok_title).not.toMatch(URL_LIKE);
    expect(video.fields.youtube_description).toContain("channel page");
    expect(video.fields.youtube_description).not.toMatch(URL_LIKE);
    expect(image.preview.instagram?.bioLink).toBe(bioLinks.instagram);
  });

  it("Facebook puts the tracked link in the first comment, not in the post", () => {
    expect(image.fields.facebook_first_comment).toBe(`Get your free estimate here: ${links.facebook}`);
    expect(image.fields.facebook_description).not.toContain(links.facebook);
    expect(image.fields.facebook_description).toContain("first comment");
  });

  it("LinkedIn and Threads carry the tracked link in the text", () => {
    expect(image.fields.linkedin_description).toContain(links.linkedin);
    expect(image.fields.threads_title).toContain(links.threads);
  });

  it("X gets no URL at all", () => {
    expect(image.fields.x_title).not.toMatch(URL_LIKE);
    expect(measure(image.fields.x_title, "chars")).toBeLessThanOrEqual(280);
  });

  it("Pinterest gets the tracked link as the Pin destination", () => {
    expect(image.fields.pinterest_link).toBe(links.pinterest);
    expect(image.fields.pinterest_description).not.toContain(links.pinterest);
  });

  it("Google Business gets the generic title and a Book button, never contact details or hashtags", () => {
    expect(image.fields.gbp_cta_type).toBe("BOOK");
    expect(image.fields.gbp_cta_url).toBe(links.google_business);
    expect(image.fields.title).not.toMatch(/\d{3}[-.\s]\d{3}[-.\s]\d{4}|@|#|https?:/);
    expect(image.fields.title).toContain("Storm-damaged roof replaced in two days.");
  });

  it("the contractor's phone number and website never reach a caption that cannot link", () => {
    expect(image.fields.instagram_description).not.toContain("512-555-0199");
    expect(image.fields.instagram_description).not.toContain("Call ");
  });

  it("every requested platform gets its own text fields, so nothing falls back to the generic title", () => {
    const expected: Record<SocialPlatform, string[]> = {
      facebook: ["facebook_title", "facebook_description"],
      instagram: ["instagram_description"],
      linkedin: ["linkedin_title", "linkedin_description"],
      threads: ["threads_title"],
      x: ["x_title"],
      bluesky: ["bluesky_title"],
      pinterest: ["pinterest_title", "pinterest_description"],
      tiktok: ["tiktok_title", "tiktok_description"],
      youtube: ["youtube_title", "youtube_description"],
      google_business: ["title"],
    };
    for (const [platform, fields] of Object.entries(expected)) {
      for (const field of fields) expect(image.fields[field], `${platform} ${field}`).toBeTruthy();
    }
  });

  it("only the platforms of the request are written", () => {
    const one = composeTexts({ business: business(), copy, kind: "image", links: { facebook: links.facebook }, bioLinks });
    expect(Object.keys(one.fields).sort()).toEqual(["facebook_alt_text", "facebook_description", "facebook_first_comment", "facebook_title", "title"]);
  });
});

describe("claims and legal lines", () => {
  it("says 'free estimate' only when the contractor confirmed it", () => {
    const paid = composeTexts({ business: business({ freeEstimates: false }), copy, kind: "image", links, bioLinks });
    expect(paid.fields.instagram_description).not.toMatch(/free/i);
    expect(paid.fields.instagram_description).toContain("get your estimate");
  });

  it("appends the licence line to every caption", () => {
    const licensed = composeTexts({ business: business({ licenseNumber: "1045678", region: "CA" }), copy, kind: "image", links, bioLinks });
    for (const field of ["instagram_description", "facebook_description", "linkedin_description", "x_title", "threads_title", "title"]) {
      expect(licensed.fields[field], field).toContain("CA Lic. #1045678");
    }
  });

  it("uses the contractor's edited caption instead of the generated one", () => {
    const edited = composeTexts({ business: business(), copy, kind: "image", links, bioLinks, caption: "Our own words about this job." });
    expect(edited.fields.facebook_description.startsWith("Our own words about this job.")).toBe(true);
  });
});

describe("hashtags", () => {
  it("are normalised, de-duplicated, capped per platform and kept off restricted Instagram tags", () => {
    expect(normaliseHashtags(copy.hashtags).slice(0, 4)).toEqual(["#roofing", "#RoofReplacement", "#AustinTX", "#shower"]);
    const texts = composeTexts({ business: business(), copy, kind: "image", links, bioLinks });
    const tagsIn = (text: string) => text.match(/#\w+/g) ?? [];
    expect(tagsIn(texts.fields.instagram_description)).not.toContain("#shower");
    expect(tagsIn(texts.fields.instagram_description).length).toBeLessThanOrEqual(10);
    expect(tagsIn(texts.fields.facebook_description).length).toBeLessThanOrEqual(3);
    expect(tagsIn(texts.fields.threads_title).length).toBeLessThanOrEqual(1);
  });

  it("YouTube tags are sent as a repeated field without the hash", () => {
    const texts = composeTexts({ business: business(), copy, kind: "video", links: { youtube: links.youtube }, bioLinks });
    expect(texts.lists["tags[]"]?.slice(0, 2)).toEqual(["roofing", "RoofReplacement"]);
  });
});

describe("limits", () => {
  const long: CreativeCopy = {
    ...copy,
    caption: Array.from({ length: 80 }, (_, i) => `Sentence number ${i + 1} about careful roofing work.`).join(" "),
    shortCaption: Array.from({ length: 30 }, (_, i) => `Short sentence ${i + 1} here.`).join(" "),
  };
  const texts = composeTexts({ business: business({ licenseNumber: "123" }), copy: long, kind: "image", links, bioLinks });

  it("every text fits its platform's limit", () => {
    const checks: [string, { max: number; unit: Parameters<typeof measure>[1] }][] = [
      ["instagram_description", TEXT_LIMITS.instagram],
      ["x_title", TEXT_LIMITS.x],
      ["threads_title", TEXT_LIMITS.threads],
      ["bluesky_title", TEXT_LIMITS.bluesky],
      ["pinterest_description", TEXT_LIMITS.pinterestDescription],
      ["pinterest_title", TEXT_LIMITS.pinterestTitle],
      ["tiktok_title", TEXT_LIMITS.tiktokPhotoTitle],
      ["title", TEXT_LIMITS.googleBusiness],
    ];
    for (const [field, limit] of checks) expect(measure(texts.fields[field], limit.unit), field).toBeLessThanOrEqual(limit.max);
  });

  it("keeps the call to action and licence line when the body has to be shortened", () => {
    expect(texts.fields.x_title).toContain("Lic. #123");
    expect(texts.fields.x_title).toContain("link is in our profile");
    expect(texts.fields.threads_title).toContain(links.threads);
  });

  it("drops hashtags before it shortens sentences", () => {
    const body = "One. Two.";
    const out = assemble({ body, fixed: ["CTA."], hashtags: ["#aaaaaaaa", "#bbbbbbbb"] }, { max: 30, unit: "chars" });
    expect(out).toBe("One. Two.\n\nCTA.\n\n#aaaaaaaa");
    expect(assemble({ body, fixed: ["CTA."], hashtags: ["#aaaaaaaa"] }, { max: 16, unit: "chars" })).toBe("One. Two.\n\nCTA.");
  });

  it("trims at a sentence end, else at a word, never inside one", () => {
    expect(trimToFit("First sentence. Second sentence is longer.", { max: 30, unit: "chars" })).toBe("First sentence.");
    expect(trimToFit("Averyveryverylongword and more words", { max: 30, unit: "chars" })).toBe("Averyveryverylongword and…");
    // Threads counts UTF-8 bytes: an emoji is four.
    expect(measure(trimToFit("🏠🏠🏠🏠🏠🏠", { max: 10, unit: "bytes" }), "bytes")).toBeLessThanOrEqual(10);
  });

  it("removes whole sentences that carry a URL or contact details", () => {
    expect(withoutUrls("Great job. See www.acme.com/roofs today. Thanks!")).toBe("Great job. Thanks!");
    expect(withoutContactDetails("New deck. Email bob@acme.com. Call (512) 555-0199. Follow @acmedecks. Done.")).toBe("New deck. Done.");
    // Decimals are not sentence ends and survive.
    expect(withoutUrls("We laid 3.5 squares. Nice.")).toBe("We laid 3.5 squares. Nice.");
  });
});
