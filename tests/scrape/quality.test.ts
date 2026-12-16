import { describe, expect, it } from "vitest";
import { planPages } from "@/server/scrape/crawl";
import { extractAddresses, extractImages, extractLogoCandidates, extractText, loadHtml } from "@/server/scrape/extract";

/** Extraction weaknesses found by scanning real contractor websites, each reduced to the markup that caused it. */

const HOME = "https://ridge-builders.com/";

describe("srcset with commas inside image CDN URLs", () => {
  const html = `<img alt="Kitchen remodel" srcset="https://dyn.cdn.example/p/abc/width=320,height=213 320w, https://dyn.cdn.example/p/abc/width=1920,height=1280,fit=cover 1920w, https://dyn.cdn.example/p/abc/width=640,height=427 640w">`;

  it("keeps each URL whole and picks the widest", () => {
    expect(extractImages(loadHtml(html), HOME).map((image) => image.url)).toEqual(["https://dyn.cdn.example/p/abc/width=1920,height=1280,fit=cover"]);
  });

  it("still reads ordinary and density-descriptor srcsets, and skips data: and javascript: candidates", () => {
    const plain = '<img srcset="/a-400.jpg 400w,/a-1200.jpg 1200w, /a-800.jpg 800w">';
    expect(extractImages(loadHtml(plain), HOME).map((image) => image.url)).toEqual(["https://ridge-builders.com/a-1200.jpg"]);
    const hostile = '<img srcset="data:image/png;base64,AAAA 2000w, javascript:alert(1) 1900w, /real.jpg 1000w">';
    expect(extractImages(loadHtml(hostile), HOME).map((image) => image.url)).toEqual(["https://ridge-builders.com/real.jpg"]);
  });
});

describe("logo detection", () => {
  it("treats the image linking back to the home page as the logo, not as a work photo", () => {
    const $ = loadHtml(`<div class="top"><a href="/"><img src="https://imagedelivery.net/x/83f3/public" alt="Ridge Builders"></a></div>
      <img src="https://imagedelivery.net/x/e8e6/public" alt="New roof on a brick house">`);
    expect(extractLogoCandidates($, HOME)).toEqual([{ url: "https://imagedelivery.net/x/83f3/public", source: "header-logo" }]);
    expect(extractImages($, HOME).map((image) => image.alt)).toEqual(["New roof on a brick house"]);
  });

  it("honours a site builder's data-logo marker", () => {
    const $ = loadHtml('<img src="https://cdn.example/brand/public" alt="Ridge Builders" data-logo="">');
    expect(extractLogoCandidates($, HOME).map((logo) => logo.url)).toEqual(["https://cdn.example/brand/public"]);
  });

  it("does not take award and review-site badges for the contractor's logo", () => {
    const $ = loadHtml(`<header><a href="/"><img class="logo" src="/img/ridge-logo.png" alt="Ridge Builders"></a>
      <img class="logo" src="/img/top-work-places-2025-logo.png" alt="Top Work Places">
      <img class="badge-logo" src="/img/angi-super-service-logo.png" alt="Angi Super Service Award"></header>`);
    expect(extractLogoCandidates($, HOME).map((logo) => logo.url)).toEqual(["https://ridge-builders.com/img/ridge-logo.png"]);
  });

  it("does not count a link to another page or another site as a home link", () => {
    const $ = loadHtml('<a href="/gallery/"><img src="/img/deck.jpg" alt="Deck"></a><a href="https://other.example/"><img src="/img/porch.jpg" alt="Porch"></a>');
    expect(extractLogoCandidates($, HOME)).toEqual([]);
    expect(extractImages($, HOME)).toHaveLength(2);
  });
});

describe("readable text leaves out the site header", () => {
  it("drops the top-level header with its menu but keeps headers inside the content", () => {
    const $ = loadHtml(`<body><header class="wg-header"><a href="/reviews/">Reviews</a><a href="/careers/">Careers</a><span>Call 214-892-2225</span></header>
      <main><article><header><h1>Drain Cleaning</h1></header><p>We clear clogged drains the same day.</p></article></main>
      <div role="banner">Sale banner</div></body>`);
    const text = extractText($);
    expect(text).toBe("Drain Cleaning\nWe clear clogged drains the same day.");
  });
});

describe("addresses", () => {
  it("writes an address with or without a comma before the ZIP code the same way, once", () => {
    const $ = loadHtml("<p>2615 Big Town Blvd, Dallas, TX, 75150</p><footer>2615 Big Town Blvd, Dallas, TX 75150</footer>");
    expect(extractAddresses($)).toEqual(["2615 Big Town Blvd, Dallas, TX 75150"]);
  });
});

describe("planPages classifies by the most specific path segment", () => {
  const link = (path: string, text: string) => ({ url: `https://ridge-builders.com${path}`, text });

  it("reads service-area, review and location pages as what they are", () => {
    const planned = planPages(
      [
        link("/service-area/", "Service Area"),
        link("/about-us/reviews/", "Reviews"),
        link("/locations/austin/", "Austin"),
        link("/drain-sewer/line-location/", "Line Location"),
        link("/about-us/", "About Us / Our Services"),
        link("/services/", "Services"),
      ],
      HOME,
      10,
    );
    const kindOf = (path: string) => planned.find((page) => page.url.endsWith(path))?.kind;
    expect(kindOf("/service-area/")).toBe("service-area");
    expect(kindOf("/about-us/reviews/")).toBe("reviews");
    expect(kindOf("/locations/austin/")).toBe("service-area");
    expect(kindOf("/drain-sewer/line-location/")).not.toBe("service-area");
    expect(kindOf("/about-us/")).toBe("about");
    expect(kindOf("/services/")).toBe("services");
  });
});
