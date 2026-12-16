import { describe, expect, it } from "vitest";
import { brandStylesheetUrls, colorsFromCss, colorsFromHtml } from "@/server/scrape/colors";
import { extractAddresses, extractEmails, extractHeadings, extractLinks, extractLogoCandidates, extractPage, extractPhones, extractStructuredData, extractTestimonials, extractText, loadHtml, resolveUrl } from "@/server/scrape/extract";
import { parseRobots } from "@/server/scrape/robots";

/** Hostile markup and text aimed at the extractors: runaway regular expressions, quadratic walks, unsafe URLs and keys. */

const MB = 1024 * 1024;

function timed(work: () => unknown): number {
  const started = performance.now();
  work();
  return performance.now() - started;
}

/** Each case was minutes long before its fix; a second is generous on a busy machine and still catches a regression. */
const PER_EXTRACTOR_MS = 1_000;

describe("extractors finish quickly on 1 MB of adversarial input", () => {
  const page = (body: string) => loadHtml(`<html><body>${body}</body></html>`);

  it.each([
    ["unclosed tags", () => "<a ".repeat(MB / 3)],
    ["unclosed raw-text openers", () => "<script ".repeat(MB / 8)],
    ["tags interleaved with comments", () => "<!-- <a".repeat(MB / 7)],
    ["unclosed attribute quotes", () => '<div title="'.repeat(MB / 12)],
  ])("parses %s", (_label, input) => {
    const html = input();
    expect(timed(() => extractPage(html, "https://contractor-site.com/"))).toBeLessThan(PER_EXTRACTOR_MS * 3);
  });

  it.each([
    ["digits and dashes", "1-".repeat(MB / 2)],
    ["area codes without numbers", "(555) ".repeat(MB / 6)],
    ["digit runs with separators", "555.555.".repeat(MB / 8)],
  ])("phones: %s", (_label, text) => {
    const $ = page(`<p>${text}</p>`);
    expect(timed(() => extractPhones($))).toBeLessThan(PER_EXTRACTOR_MS);
  });

  it.each([
    ["dotted domain without a TLD", `a@${"a.".repeat(MB / 2)}!`],
    ["dotted local part", `${"a.".repeat(MB / 4)}@${"a-".repeat(MB / 4)}`],
    ["repeated half-addresses", "a@a.".repeat(MB / 4)],
    ["numeric labels", `a@${"b.1".repeat(MB / 3)}`],
  ])("emails: %s", (_label, text) => {
    const $ = page(`<p>${text}</p>`);
    expect(timed(() => extractEmails($))).toBeLessThan(PER_EXTRACTOR_MS);
  });

  it.each([
    ["a number and words without a suffix", `1 ${"a ".repeat(MB / 2)}`],
    ["suffixes without a state", "1 St ".repeat(MB / 5)],
    ["streets without a ZIP", "1 Main St, a b c ".repeat(MB / 17)],
    ["post office boxes without a state", "PO Box 1 a ".repeat(MB / 11)],
  ])("addresses: %s", (_label, text) => {
    const $ = page(`<p>${text}</p>`);
    expect(timed(() => extractAddresses($))).toBeLessThan(PER_EXTRACTOR_MS);
  });

  it.each([
    ["url( without a closing parenthesis", "url(".repeat(MB / 4)],
    ["quoted url( without a closing quote", 'a{b:url("'.repeat(MB / 9)],
    ["unclosed comments", "/*".repeat(MB / 2)],
    ["colour functions without a closing parenthesis", `a{color:${"rgb(".repeat(MB / 4)}}`],
    ["hashes", `a{color:${"#".repeat(MB)}}`],
    ["opening braces", "a{".repeat(MB / 2)],
  ])("colours in a stylesheet: %s", (_label, css) => {
    expect(timed(() => colorsFromCss(css))).toBeLessThan(PER_EXTRACTOR_MS);
  });

  it("colours in an inline style attribute", () => {
    const $ = loadHtml(`<div style="${"url(".repeat(MB / 4)}"></div>`);
    expect(timed(() => colorsFromHtml($))).toBeLessThan(PER_EXTRACTOR_MS);
  });

  it("robots.txt wildcards that would backtrack exponentially as a regular expression", () => {
    const robots = parseRobots(`User-agent: *\nDisallow: /${"*a".repeat(30)}b\nDisallow: /${"*".repeat(5000)}z$\n`);
    let allowed = false;
    expect(timed(() => (allowed = robots.isAllowed(`/${"a".repeat(2000)}`)))).toBeLessThan(250);
    expect(allowed).toBe(true);
  });

  it("headings nested inside each other around a huge text node", () => {
    const $ = loadHtml(`${"<h1><div>".repeat(390)}${"<span>x</span>".repeat(150_000)}`);
    let headings: string[] = [];
    expect(timed(() => (headings = extractHeadings($)))).toBeLessThan(PER_EXTRACTOR_MS);
    expect(headings.length).toBeGreaterThan(0);
  });

  it("testimonial blocks nested 380 deep around 100,000 paragraphs", () => {
    const $ = loadHtml(`${'<div class="review"><cite>A</cite>'.repeat(380)}${"<p>xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx</p>".repeat(100_000)}`);
    expect(timed(() => extractTestimonials($))).toBeLessThan(PER_EXTRACTOR_MS);
  });

  it("testimonial blocks around a multi-megabyte text node", () => {
    const $ = loadHtml(`${'<div class="testimonial"><span class="author">Ann</span><p>'.repeat(150)}${"word ".repeat(MB)}`);
    expect(timed(() => extractTestimonials($))).toBeLessThan(PER_EXTRACTOR_MS);
  });
});

describe("testimonials stay correct after the size limits", () => {
  it("still pairs a quote with its author and skips a block too large to be one testimonial", () => {
    const quote = "They replaced our roof in two days and cleaned up every nail.";
    const ok = `<div class="testimonial"><blockquote>${quote}</blockquote><cite>Maria G.</cite></div>`;
    const huge = `<div class="testimonial"><blockquote>${"<span>filler</span>".repeat(300)}</blockquote><cite>Sam</cite></div>`;
    expect(extractTestimonials(loadHtml(ok + huge))).toEqual([{ author: "Maria G.", text: quote, rating: 0 }]);
  });

  it("skips a quote longer than the limit instead of cutting it", () => {
    const html = `<div class="testimonial"><blockquote>${"great work ".repeat(400)}</blockquote><cite>Lee</cite></div>`;
    expect(extractTestimonials(loadHtml(html))).toEqual([]);
  });

  it("reads one testimonial per card inside a wrapper that is itself marked as reviews", () => {
    const card = (name: string) => `<div class="review-card"><p>"Honest pricing and the crew showed up on time every day."</p><span class="reviewer">${name}</span><span aria-label="5 out of 5 stars"></span></div>`;
    const $ = loadHtml(`<section class="reviews"><h2>What customers say</h2>${card("Ann")}${card("Bob").replace("Honest", "Fair")}</section>`);
    expect(extractTestimonials($)).toEqual([
      { author: "Ann", text: "Honest pricing and the crew showed up on time every day.", rating: 5 },
      { author: "Bob", text: "Fair pricing and the crew showed up on time every day.", rating: 5 },
    ]);
  });
});

describe("JSON-LD cannot change object prototypes", () => {
  // Written as raw JSON: in a JavaScript object literal "__proto__" would set the prototype instead of making a key.
  const html = `<script type="application/ld+json">{
    "@type": "RoofingContractor",
    "name": "Summit Roofing",
    "telephone": "512-555-0142",
    "__proto__": { "isAdmin": true, "name": "Injected" },
    "constructor": { "prototype": { "polluted": true } },
    "address": { "@type": "PostalAddress", "__proto__": { "polluted": true }, "streetAddress": "1 Main St" }
  }</script>`;

  it("drops __proto__, constructor and prototype keys from the stored copy", () => {
    const data = extractStructuredData(loadHtml(html), "https://summitroofing.com/");
    const raw = data.raw[0]!;
    expect(Object.getPrototypeOf(raw)).toBe(Object.prototype);
    expect(Object.keys(raw)).not.toContain("__proto__");
    expect(Object.keys(raw)).not.toContain("constructor");
    expect((raw as Record<string, unknown>).isAdmin).toBeUndefined();
    const address = raw.address as Record<string, unknown>;
    expect(Object.getPrototypeOf(address)).toBe(Object.prototype);
    expect(address.polluted).toBeUndefined();
    expect(data.businesses[0]!.name).toBe("Summit Roofing");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
  });

  it("ignores malformed blocks and keeps the valid ones", () => {
    const page = extractPage(
      `<script type="application/ld+json">{"@type":"Plumber","name":"Good Plumbing"</script>
       <script type="application/ld+json">[1,2,</script>
       <script type="application/ld+json">null</script>
       <script type="application/ld+json">"just a string"</script>
       <script type="application/ld+json">{"@type":["Plumber"],"name":{"@value":"Flow Plumbing"},"telephone":["(737) 555-0100"]}</script>`,
      "https://flowplumbing.com/",
    );
    expect(page.structured.businesses.map((b) => [b.name, b.telephone])).toEqual([["Flow Plumbing", "(737) 555-0100"]]);
  });
});

describe("URLs the extractors return are always fetchable http(s) without credentials", () => {
  const html = `<html><head>
    <base href="https://elsewhere.example.net/assets/">
    <link rel="stylesheet" href="theme.css">
    <link rel="stylesheet" href="https://acme-roofing.com/wp-content/themes/acme/style.css">
    <link rel="icon" href="data:image/png;base64,AAAA">
    <link rel="apple-touch-icon" href="javascript:alert(1)">
    <meta property="og:image" content="vbscript:msgbox(1)">
    </head><body>
    <a href="/services/">Services</a>
    <a href="https://acme-roofing.com/about/">About</a>
    <a href="https://acme-roofing.com@127.0.0.1/contact/">Contact</a>
    <a href=" JAVASCRIPT:alert(1)">x</a>
    <a href="java&#x09;script:alert(1)">y</a>
    <img class="logo" src="data:image/svg+xml,<svg/>" data-src="javascript:alert(1)">
    <img src="  data:image/png;base64,AAAA" width="800" height="600">
    <img srcset="javascript:alert(1) 1200w, https://cdn.acme-roofing.com/roof.jpg 800w" width="800" height="600">
    <img src="file:///etc/passwd" width="800" height="600">
    <img src="https://user:pw@acme-roofing.com/secret.jpg" width="800" height="600">
    <p>Hello<script>document.write("Call 512-555-0199")</script> world</p>
    </body></html>`;
  const page = extractPage(html, "https://acme-roofing.com/");
  const returned = [...page.links.map((l) => l.url), ...page.images.map((i) => i.url), ...page.logoCandidates.map((l) => l.url)];

  it("never returns script, data, file or credentialled URLs", () => {
    for (const url of returned) {
      const parsed = new URL(url);
      expect(["http:", "https:"]).toContain(parsed.protocol);
      expect(parsed.username + parsed.password).toBe("");
    }
    expect(resolveUrl("https://a.example@127.0.0.1/", "https://acme-roofing.com/")).toBeNull();
    expect(resolveUrl("java\tscript:alert(1)", "https://acme-roofing.com/")).toBeNull();
  });

  it("follows <base href> for resolution but never lets it steer links off the site", () => {
    expect(page.links.map((l) => l.url)).toEqual(["https://acme-roofing.com/about/"]);
    expect(extractLinks(loadHtml(html), "https://acme-roofing.com/").every((l) => new URL(l.url).hostname === "acme-roofing.com")).toBe(true);
  });

  it("resolves stylesheets against <base href> and keeps only same-site ones", () => {
    expect(brandStylesheetUrls(loadHtml(html), "https://acme-roofing.com/")).toEqual(["https://acme-roofing.com/wp-content/themes/acme/style.css"]);
    const sameSiteBase = loadHtml('<base href="https://acme-roofing.com/static/"><link rel="stylesheet" href="brand.css">');
    expect(brandStylesheetUrls(sameSiteBase, "https://acme-roofing.com/about/")).toEqual(["https://acme-roofing.com/static/brand.css"]);
  });

  it("keeps script content out of the text and the phone numbers", () => {
    expect(page.text).toContain("Hello world");
    expect(page.text).not.toContain("512-555-0199");
    expect(page.phones).toEqual([]);
    expect(extractText(loadHtml("<p>a<style>p{color:red}</style>b</p>"))).toBe("ab");
  });

  it("offers no logo from script or data URLs", () => {
    expect(extractLogoCandidates(loadHtml(html), "https://acme-roofing.com/")).toEqual([]);
  });
});
