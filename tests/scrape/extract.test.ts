import { describe, expect, it } from "vitest";
import { classifySocialUrl, extractPage, normalizeEmail, normalizePhone, plainText } from "@/server/scrape/extract";
import { fixture } from "./helpers";

const ROOFING_URL = "https://summitpeakroofing.com/";
const PLUMBING_URL = "https://riveraplumbingsa.com/";

describe("extractPage on a roofing contractor site with JSON-LD", () => {
  const page = extractPage(fixture("roofing-home.html"), ROOFING_URL);

  it("reads title, description, canonical, Open Graph and theme colour", () => {
    expect(page.meta.title).toBe("Austin Roof Replacement & Repair | Summit Peak Roofing");
    expect(page.meta.description).toMatch(/^Family-owned roofing contractor/);
    expect(page.meta.canonical).toBe(ROOFING_URL);
    expect(page.meta.og).toMatchObject({ site_name: "Summit Peak Roofing", image: "https://summitpeakroofing.com/wp-content/uploads/2024/05/og-share.jpg" });
    expect(page.meta.themeColor).toBe("#1d4e89");
    expect(page.meta.siteName).toBe("Summit Peak Roofing");
  });

  it("reads the business from a JSON-LD @graph and ignores the offered Service and the WebSite", () => {
    expect(page.structured.businesses).toHaveLength(1);
    const business = page.structured.businesses[0]!;
    expect(business).toMatchObject({
      types: ["RoofingContractor", "LocalBusiness"],
      name: "Summit Peak Roofing",
      telephone: "+1-512-555-0142",
      email: "office@summitpeakroofing.com",
      logo: "https://summitpeakroofing.com/wp-content/uploads/summit-logo.png",
      address: "4120 Burnet Rd, Suite 200, Austin, TX 78756",
      areaServed: ["Austin", "Round Rock", "Cedar Park"],
      openingHours: ["Monday, Tuesday, Wednesday, Thursday, Friday 07:00-18:00"],
    });
    expect(business.sameAs).toContain("https://www.yelp.com/biz/summit-peak-roofing-austin");
    expect(page.structured.raw).toHaveLength(1);
    expect(page.structured.raw[0]).toMatchObject({ name: "Summit Peak Roofing" });
  });

  it("reads the aggregate rating and verbatim reviews with their stated ratings", () => {
    expect(page.structured.rating).toEqual({ value: 4.9, count: 127 });
    expect(page.structured.reviews).toEqual([
      { author: "Maria G.", text: "They replaced our whole roof in two days after the hail storm and cleaned up every nail.", rating: 5 },
      { author: "Dan P.", text: "Honest inspection, no pressure, and the price matched the estimate.", rating: 4 },
    ]);
  });

  it("keeps the visible copy and drops navigation, footer and the cookie banner", () => {
    expect(page.text).toContain("Austin's Trusted Roofing Contractor");
    expect(page.text).toContain("Seamless gutters");
    expect(page.text).not.toMatch(/cookies/i);
    expect(page.text).not.toContain("Areas We Serve");
    expect(page.text).not.toContain("4120 Burnet Rd");
    expect(page.text).not.toMatch(/ {2}/);
    expect(page.headings).toEqual(["Austin's Trusted Roofing Contractor", "Our Services", "What Homeowners Say"]);
  });

  it("finds phones from tel: links and text, normalised and without order or licence numbers", () => {
    expect(page.phones).toEqual(["(512) 555-0142", "(512) 555-0199"]);
  });

  it("finds the email address once although it appears in a mailto with a subject and in the text", () => {
    expect(page.emails).toEqual(["office@summitpeakroofing.com"]);
  });

  it("finds the postal address written over two lines in the footer", () => {
    expect(page.addresses).toEqual(["4120 Burnet Rd, Suite 200, Austin, TX 78756"]);
  });

  it("keeps social profiles and skips share buttons", () => {
    expect(page.socialLinks).toEqual({
      instagram: "https://www.instagram.com/summitpeakroofing/",
      youtube: "https://www.youtube.com/@summitpeakroofing",
      nextdoor: "https://nextdoor.com/pages/summit-peak-roofing-austin-tx/",
    });
  });

  it("ranks logo candidates: JSON-LD logo, touch icon, large icons, share image last, no .ico", () => {
    expect(page.logoCandidates.map((c) => c.source)).toEqual(["jsonld", "apple-touch-icon", "icon", "icon", "og-image"]);
    expect(page.logoCandidates[2]!.url).toBe("https://summitpeakroofing.com/android-chrome-192x192.png");
    expect(page.logoCandidates.some((c) => c.url.endsWith(".ico"))).toBe(false);
  });

  it("returns content photos largest first, without icons, trackers or the logo", () => {
    expect(page.images.map((i) => [i.url, i.alt])).toEqual([
      ["https://summitpeakroofing.com/wp-content/uploads/2024/05/metal-roof-westlake.jpg", "New standing seam metal roof in Westlake"],
      ["https://summitpeakroofing.com/wp-content/uploads/2024/04/gutter-install.jpg", "Seamless gutter installation"],
    ]);
  });

  it("lists internal links with their anchor text and no external ones", () => {
    expect(page.links).toContainEqual({ url: "https://summitpeakroofing.com/testimonials/", text: "Reviews" });
    expect(page.links).toContainEqual({ url: "https://summitpeakroofing.com/areas-we-serve/", text: "Areas We Serve" });
    expect(page.links.every((link) => link.url.startsWith(ROOFING_URL))).toBe(true);
  });

  it("reads testimonial blocks verbatim, without the decorative quotation marks", () => {
    expect(page.testimonials).toEqual([
      { author: "Maria G.", text: "They replaced our whole roof in two days after the hail storm and cleaned up every nail.", rating: 0 },
      { author: "Kevin R., Round Rock", text: "Fast response after a leak during a storm. Tarped the same evening and fixed it that week.", rating: 5 },
    ]);
  });
});

describe("extractPage on a messy WordPress page", () => {
  const page = extractPage(fixture("wordpress-messy.html"), PLUMBING_URL);

  it("normalises phones from tel: links with encoded spaces and extensions", () => {
    expect(page.phones).toEqual(["(210) 555-0123", "(210) 555-0188"]);
  });

  it("decodes Cloudflare-protected emails and drops placeholder and file-name addresses", () => {
    expect(page.emails).toEqual(["office@riveraplumbingsa.com", "service@riveraplumbingsa.com"]);
  });

  it("finds a single-line street address", () => {
    expect(page.addresses).toEqual(["815 S Flores St, San Antonio, TX 78204"]);
  });

  it("uses the lazy-loaded logo instead of the placeholder", () => {
    expect(page.logoCandidates).toEqual([{ url: "https://riveraplumbingsa.com/wp-content/uploads/2023/01/rivera-wordmark.svg", source: "header-logo" }]);
  });

  it("picks real sources from data-lazy-src and srcset, and skips thumbnails, spinners and placeholders", () => {
    expect(page.images.map((i) => i.url)).toEqual([
      "https://riveraplumbingsa.com/wp-content/uploads/2023/03/bathroom-1200x800.jpg",
      "https://riveraplumbingsa.com/wp-content/uploads/2023/03/tankless-install-1024x768.jpg",
    ]);
  });

  it("classifies profile links and ignores share intents", () => {
    expect(page.socialLinks).toEqual({
      facebook: "https://www.facebook.com/RiveraPlumbingSA/",
      x: "https://x.com/riveraplumbing",
      google: "https://www.google.com/maps/place/Rivera+Plumbing/@29.4,-98.5,15z",
      tiktok: "https://www.tiktok.com/@riveraplumbing",
    });
  });

  it("pairs each testimonial with its own author and never the section intro", () => {
    expect(page.testimonials).toEqual([
      { author: "Linda M.", text: "Showed up within the hour and fixed the slab leak without tearing up the whole floor.", rating: 0 },
      { author: "Tom B.", text: "Great price on our new water heater and they hauled the old one away.", rating: 0 },
    ]);
  });

  it("keeps every label of a page that is linked twice", () => {
    expect(page.links).toContainEqual({ url: "https://riveraplumbingsa.com/contact-us/", text: "Contact Us / Book Online" });
  });
});

describe("extractPage on a minimal one-page site", () => {
  const page = extractPage(fixture("minimal.html"), "http://oakhollowpainting.com/");

  it("returns what is there and empty values for the rest", () => {
    expect(page.meta.title).toBe("Oak Hollow Painting");
    expect(page.meta.description).toBeNull();
    expect(page.structured).toEqual({ businesses: [], rating: null, reviews: [], raw: [] });
    expect(page.phones).toEqual(["(828) 555-0177"]);
    expect(page.emails).toEqual(["jim@oakhollowpainting.com"]);
    expect(page.addresses).toEqual([]);
    expect(page.socialLinks).toEqual({});
    expect(page.logoCandidates).toEqual([]);
    expect(page.images).toEqual([]);
    expect(page.links).toEqual([]);
    expect(page.testimonials).toEqual([]);
    expect(page.text).toContain("Interior and exterior painting in Asheville, NC.");
  });
});

describe("extractPage on hostile content", () => {
  const hugeDataUri = "A".repeat(1_200_000);
  const nestedJson = `${'{"@type":"Thing","child":'.repeat(4000)}{}${"}".repeat(4000)}`;
  const deepMarkup = `${"<div>".repeat(150_000)}deep text 303-555-0144${"</div>".repeat(150_000)}`;
  const html = fixture("hostile.html")
    .replaceAll("{{HUGE_DATA_URI}}", hugeDataUri)
    .replace("{{NESTED_JSONLD}}", nestedJson)
    .replace("{{DEEP_NESTING}}", deepMarkup);

  const started = Date.now();
  const page = extractPage(html, "https://brightsparkelectric.com/");
  const elapsed = Date.now() - started;

  it("finishes quickly although the markup is nested 150,000 levels deep", () => {
    expect(html.length).toBeGreaterThan(3_000_000);
    expect(elapsed).toBeLessThan(5_000);
    expect(page.text).toContain("deep text 303-555-0144");
  });

  it("strips markup and scripts out of JSON-LD strings", () => {
    const business = page.structured.businesses[0]!;
    expect(business.name).toBe("Bright Spark Electric");
    expect(business.description).toBe("Wiring and panels");
    expect(page.structured.reviews).toEqual([{ author: "Eve", text: "Fixed our panel quickly and explained everything clearly.", rating: 0 }]);
    expect(JSON.stringify(page.structured.raw)).not.toMatch(/<script|<img|onerror/i);
  });

  it("rejects ratings on another scale instead of rescaling them", () => {
    expect(page.structured.rating).toBeNull();
  });

  it("drops javascript: and data: URLs everywhere", () => {
    expect(page.structured.businesses[0]!.logo).toBeNull();
    expect(page.structured.businesses[0]!.sameAs).toEqual(["https://www.linkedin.com/company/bright-spark-electric"]);
    expect(page.links).toEqual([]);
    expect(page.images.map((i) => i.url)).toEqual(["https://brightsparkelectric.com/photos/panel-upgrade.jpg"]);
    expect(page.images[0]!.alt).toBe("Panel upgrade");
  });

  it("keeps script, noscript and hidden content out of the readable text and the title", () => {
    expect(page.meta.title).toBe("Bright Spark Electric");
    expect(page.meta.description).toBe("Electricians in Denver");
    expect(page.text).not.toContain("303-555-0999");
    expect(page.text).not.toContain("303-555-0998");
    expect(page.text).not.toContain("Hidden text");
    expect(page.phones).not.toContain("(303) 555-0999");
  });
});

describe("normalisers", () => {
  it("normalises US phone numbers and rejects everything else", () => {
    expect(normalizePhone("+1 (512) 555-0142")).toBe("(512) 555-0142");
    expect(normalizePhone("512.555.0142")).toBe("(512) 555-0142");
    expect(normalizePhone("15125550142")).toBe("(512) 555-0142");
    expect(normalizePhone("555-0142")).toBeNull();
    expect(normalizePhone("(012) 555-0142")).toBeNull();
    expect(normalizePhone("(911) 555-0142")).toBeNull();
    expect(normalizePhone("+44 20 7946 0958")).toBeNull();
  });

  it("normalises emails and rejects placeholders and image names", () => {
    expect(normalizeEmail("mailto:Office@Example-Roofing.com")).toBe("office@example-roofing.com");
    expect(normalizeEmail("noreply@roofing.com")).toBeNull();
    expect(normalizeEmail("you@example.com")).toBeNull();
    expect(normalizeEmail("logo@2x.png")).toBeNull();
    expect(normalizeEmail("not an email")).toBeNull();
  });

  it("classifies social profiles and rejects posts and share links", () => {
    expect(classifySocialUrl("http://www.facebook.com/acme")).toEqual({ key: "facebook", url: "https://www.facebook.com/acme" });
    expect(classifySocialUrl("https://www.instagram.com/p/abc123/")).toBeNull();
    expect(classifySocialUrl("https://www.linkedin.com/company/acme-roofing")).toEqual({ key: "linkedin", url: "https://www.linkedin.com/company/acme-roofing" });
    expect(classifySocialUrl("https://www.pinterest.com/acmeroofing/")?.key).toBe("pinterest");
    expect(classifySocialUrl("https://www.youtube.com/watch?v=xyz")).toBeNull();
    expect(classifySocialUrl("https://maps.app.goo.gl/abc")?.key).toBe("google");
  });

  it("turns structured strings into capped plain text", () => {
    expect(plainText("&lt;script&gt;bad()&lt;/script&gt;Good &amp; <b>bold</b>")).toBe("Good & bold");
    expect(plainText("x".repeat(50), 10)).toHaveLength(10);
    expect(plainText({ not: "a string" })).toBe("");
  });
});
