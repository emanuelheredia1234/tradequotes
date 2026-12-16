import { describe, expect, it } from "vitest";
import { BlockList } from "node:net";
import { isBlockedAddress, safeFetch, ScrapeError } from "@/server/scrape/fetch";
import { extractPage, loadHtml, extractText } from "@/server/scrape/extract";
import { colorsFromCss, colorsFromHtml } from "@/server/scrape/colors";
import { parseRobots } from "@/server/scrape/robots";

function time(label: string, fn: () => unknown) {
  const t = Date.now();
  fn();
  console.log(label, Date.now() - t, "ms");
}

describe("probe", () => {
  it("addresses", async () => {
    for (const a of ["::ffff:7f00:1", "::ffff:127.0.0.1", "::127.0.0.1", "::7f00:1", "64:ff9b:1::a00:1", "2001::1", "::ffff:0:7f00:1", "fd00::1", "::"]) {
      console.log(a, isBlockedAddress(a));
    }
    for (const u of ["http://017700000001/", "http://0x7f.1/", "http://[::ffff:7f00:1]/", "http://[::127.0.0.1]/", "http://0/", "http://127.1/", "http://0177.0.0.1/", "http://public.example@127.0.0.1/", "gopher://x/", "data:text/html,hi", "http://localhost.localdomain/", "http://[0:0:0:0:0:ffff:7f00:1]/"]) {
      try {
        await safeFetch(u, { resolver: async () => [{ address: "93.184.215.14", family: 4 }], timeoutMs: 1000 });
        console.log(u, "FETCHED");
      } catch (e) {
        console.log(u, (e as ScrapeError).message);
      }
    }
    expect(new BlockList()).toBeTruthy();
  });

  it("regex", () => {
    const n = 1_000_000;
    time("markup <a ", () => loadHtml("<a ".repeat(n / 3)));
    time("markup <script ", () => loadHtml("<script ".repeat(n / 8)));
    time("css url(", () => colorsFromCss("url(".repeat(n / 4)));
    time("css url(\"", () => colorsFromCss('a{b:url("'.repeat(n / 8)));
    time("css /*", () => colorsFromCss("/*".repeat(n / 2)));
    time("phones", () => extractPage(`<p>${"1-".repeat(n / 2)}</p>`, "https://x.com/"));
    time("phones2", () => extractPage(`<p>${"(555) ".repeat(n / 6)}</p>`, "https://x.com/"));
    time("emails", () => extractPage(`<p>a@${"a.".repeat(n / 2)}!</p>`, "https://x.com/"));
    time("emails2", () => extractPage(`<p>${"a.".repeat(n / 4)}@${"a-".repeat(n / 4)}</p>`, "https://x.com/"));
    time("emails3", () => extractPage(`<p>${"a@a.".repeat(n / 4)}</p>`, "https://x.com/"));
    time("addr", () => extractPage(`<p>1 ${"a ".repeat(n / 2)}</p>`, "https://x.com/"));
    time("addr2", () => extractPage(`<p>${"1 St ".repeat(n / 5)}</p>`, "https://x.com/"));
    time("addr3", () => extractPage(`<p>1 St ${"a".repeat(n)} TX</p>`, "https://x.com/"));
    time("addr4", () => extractPage(`<p>${"1 St a ".repeat(n / 7)}</p>`, "https://x.com/"));
    time("addr5", () => extractPage(`<p>${"1 Main St, a b c ".repeat(n / 17)}</p>`, "https://x.com/"));
    time("pobox", () => extractPage(`<p>${"PO Box 1 a ".repeat(n / 11)}</p>`, "https://x.com/"));
    time("entities", () => extractPage(`<p>${"&#x1".repeat(n / 4)}</p>`, "https://x.com/"));
    time("inline style", () => colorsFromHtml(loadHtml(`<div style="${"url(".repeat(n / 4)}"></div>`)));
    time("colors rgb(", () => colorsFromCss(`a{color:${"rgb(".repeat(n / 4)}}`));
    time("colors #", () => colorsFromCss(`a{color:${"#".repeat(n)}}`));
    const robots = parseRobots(`User-agent: *\nDisallow: /${"*a".repeat(12)}b\n`);
    time("robots", () => robots.isAllowed("/" + "a".repeat(60)));
  });

  it("nested structures", () => {
    const mb = 5 * 1024 * 1024;
    time("nested divs", () => extractPage("<div>".repeat(mb / 5), "https://x.com/"));
    time("nested reviews", () => extractPage(`${'<div class="review">'.repeat(400)}${"<span>x</span>".repeat(Math.floor((mb - 8000) / 14))}`, "https://x.com/"));
    time("nested reviews2", () => extractPage(`${'<div class="review"><cite>a</cite>'.repeat(380)}${"<p>xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx</p>".repeat(100000)}`, "https://x.com/"));
    time("nested headings", () => extractPage(`${"<h1><div>".repeat(390)}${"<span>x</span>".repeat(300000)}`, "https://x.com/"));
    time("deep imgs", () => extractPage(`${"<section>".repeat(390)}${'<img src="/a.jpg">'.repeat(250000)}`, "https://x.com/"));
    time("many logos", () => extractPage(`${"<section>".repeat(390)}${'<img class="x" src="/a.jpg">'.repeat(150000)}`, "https://x.com/"));
    time("many links", () => extractPage(`${'<a href="/a">x</a>'.repeat(300000)}`, "https://x.com/"));
    time("many tel", () => extractPage(`${'<a href="tel:5125550142">x</a>'.repeat(300000)}`, "https://x.com/"));
    time("jsonld big", () => extractPage(`${'<script type="application/ld+json">' + JSON.stringify({ "@type": "Plumber", review: Array.from({ length: 5000 }, () => ({ "@type": "Review", author: "a", reviewBody: "x".repeat(30) })) }).slice(0, 290000) + "</script>"}`.repeat(15), "https://x.com/"));
    time("text", () => extractText(loadHtml("<p>a</p>".repeat(600000))));
  });
});
