import type http from "node:http";
import zlib from "node:zlib";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { downloadImage, scanWebsite } from "@/server/scrape/crawl";
import { ScrapeError } from "@/server/scrape/fetch";
import { startServer, type FixtureServer } from "./helpers";

/**
 * Hostile sites against the crawler and the image downloader. The "other" site is reached as
 * `localhost` and the contractor's as `127.0.0.1`, so they count as different sites.
 */

describe("scanWebsite cannot be steered off the contractor's site", () => {
  let other: FixtureServer;
  let site: FixtureServer;

  beforeAll(async () => {
    other = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<title>Not the contractor</title>");
    });
    const elsewhere = `http://localhost:${other.port}`;
    site = await startServer((req: http.IncomingMessage, res: http.ServerResponse) => {
      const path = new URL(req.url ?? "/", "http://fixture").pathname;
      if (path === "/redirect-out/") {
        res.writeHead(302, { location: `${elsewhere}/gallery/` });
        return res.end();
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (path === "/") {
        return res.end(`<html><head><title>Home | Ridge Builders</title>
          <link rel="stylesheet" href="${elsewhere}/theme.css">
          <link rel="icon" href="${elsewhere}/icon.png">
          </head><body>
          <a href="${elsewhere}/services/">Services</a>
          <a href="${elsewhere}/about/">About us</a>
          <a href="//localhost:${other.port}/contact/">Contact</a>
          <a href="/about-us/">About</a>
          <a href="/redirect-out/">Gallery</a>
          </body></html>`);
      }
      return res.end(`<html><head><base href="${elsewhere}/"><title>About | Ridge Builders</title></head><body><a href="/team/">Our team</a><a href="/reviews/">Reviews</a></body></html>`);
    });
  });

  afterAll(async () => {
    await site.close();
    await other.close();
  });

  it("only reads pages of the contractor's own host, even through <base href> and redirects", async () => {
    const snapshot = await scanWebsite(`${site.origin}/`, { allowPrivate: true });
    expect(snapshot.pages.map((page) => new URL(page.url).pathname)).toEqual(["/", "/about-us/"]);
    // The redirect itself is followed (safeFetch validates every hop), but the foreign page is not kept.
    expect(other.requests.map((r) => r.path).filter((path) => path !== "/gallery/" && path !== "/icon.png")).toEqual([]);
    expect(snapshot.siteName).toBe("Ridge Builders");
  });
});

describe("scanWebsite input tricks", () => {
  it.each([
    ["public.example@127.0.0.1", "invalid_url"],
    ["http://public.example@127.0.0.1/", "invalid_url"],
    ["http://2130706433/", "blocked"],
    ["0x7f.1", "blocked"],
    ["[::ffff:7f00:1]", "blocked"],
    ["LOCALHOST.:5000", "blocked"],
    ["gopher://contractor-site.com/", "invalid_url"],
    ["data:text/html,<h1>hi</h1>", "invalid_url"],
  ] as const)("refuses %s as %s", async (input, code) => {
    const error = await scanWebsite(input).then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(ScrapeError);
    expect((error as ScrapeError).code).toBe(code);
  });
});

describe("scanWebsite time budget and page cap", () => {
  let site: FixtureServer;
  let stall = true;

  beforeAll(async () => {
    const links = Array.from({ length: 40 }, (_, i) => `<a href="/page-${i}/">Page ${i}</a>`).join("");
    site = await startServer((req, res) => {
      if (req.url === "/") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(`<title>Slow Site</title>${links}`);
      }
      if (req.url === "/robots.txt") {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { "content-type": "text/html" });
      // Stalled pages send their headers and then nothing more.
      if (stall) res.write("<p>");
      else res.end("<p>A page</p>");
    });
  });

  afterAll(async () => {
    await site.close();
  });

  it("stops at the total budget however many pages stall, and says so", async () => {
    const started = Date.now();
    const snapshot = await scanWebsite(`${site.origin}/`, { allowPrivate: true, maxPages: 12, budgetMs: 3_000 });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(4_500);
    expect(snapshot.pages).toHaveLength(1);
    expect(snapshot.warnings.join(" ")).toMatch(/took too long|Stopped early/);
  });

  it("never requests more pages than the cap, even when 40 are linked", async () => {
    stall = false;
    site.requests.length = 0;
    await scanWebsite(`${site.origin}/`, { allowPrivate: true, maxPages: 3, budgetMs: 6_000 });
    expect(site.requests.filter((r) => r.path.startsWith("/page-"))).toHaveLength(2);
  });

  it("caps maxPages at 12 whatever the caller asks for", async () => {
    site.requests.length = 0;
    const snapshot = await scanWebsite(`${site.origin}/`, { allowPrivate: true, maxPages: 500, budgetMs: 15_000 });
    expect(snapshot.pages).toHaveLength(12);
    expect(site.requests.filter((r) => r.path.startsWith("/page-"))).toHaveLength(11);
  });
});

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A valid 1-bit greyscale PNG of blank rows: tens of kilobytes on the wire, `width × height` pixels decoded. */
function pngBomb(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1; // bit depth
  header[9] = 0; // greyscale
  const rows = zlib.deflateSync(Buffer.alloc((Math.ceil(width / 8) + 1) * height), { level: 9 });
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", header), pngChunk("IDAT", rows), pngChunk("IEND", Buffer.alloc(0))]);
}

describe("downloadImage against hostile files", () => {
  let server: FixtureServer;
  let leaks: FixtureServer;
  const routes: Record<string, [string, Buffer | string]> = {};

  beforeAll(async () => {
    leaks = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "image/png" });
      res.end();
    });
    const bomb = pngBomb(30_000, 30_000);
    const frame = await sharp({ create: { width: 300, height: 200, channels: 4, background: "#cc3300" } }).png().toBuffer();
    const animated = await sharp([frame, frame, frame, frame], { join: { animated: true } }).gif().toBuffer();
    const leakySvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100">
      <image href="http://127.0.0.1:${leaks.port}/a.png" width="10" height="10"/>
      <image xlink:href="file:///etc/passwd" width="10" height="10"/>
      <rect width="100" height="100" fill="#1d4e89"/></svg>`;
    const giantSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="1000000" height="1000000"><rect width="1000000" height="1000000" fill="#1d4e89"/></svg>';
    const entitySvg = `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;"><!ENTITY d "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;"><!ENTITY e "&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;"><!ENTITY f "&e;&e;&e;&e;&e;&e;&e;&e;&e;&e;"><!ENTITY g "&f;&f;&f;&f;&f;&f;&f;&f;&f;&f;">]><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><text>&g;</text></svg>`;
    Object.assign(routes, {
      "/bomb.png": ["image/png", bomb],
      "/animated.gif": ["image/gif", animated],
      "/leaky.svg": ["image/svg+xml", leakySvg],
      "/giant.svg": ["image/svg+xml", giantSvg],
      "/entities.svg": ["image/svg+xml", entitySvg],
      "/page.html": ["image/jpeg", "<!doctype html><html><body>hello</body></html>"],
      "/script.js": ["image/png", "alert(1)"],
      "/pdf": ["image/png", "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>"],
    });
    server = await startServer((req, res) => {
      const route = routes[req.url ?? ""];
      if (!route) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { "content-type": route[0] });
      res.end(route[1]);
    });
  });

  afterAll(async () => {
    await server.close();
    await leaks.close();
  });

  it.each(["/page.html", "/script.js", "/pdf"])("returns null for %s, which is not an image whatever its Content-Type says", async (path) => {
    expect(await downloadImage(`${server.origin}${path}`, { allowPrivate: true })).toBeNull();
  });

  it("refuses a decompression bomb by its pixel count without decoding it", async () => {
    expect(routes["/bomb.png"]![1].length).toBeLessThan(500_000);
    const started = Date.now();
    expect(await downloadImage(`${server.origin}/bomb.png`, { allowPrivate: true })).toBeNull();
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it("accepts an animated GIF and reports the size of one frame", async () => {
    expect(await downloadImage(`${server.origin}/animated.gif`, { allowPrivate: true })).toMatchObject({ mime: "image/gif", width: 300, height: 200 });
  });

  it("renders an SVG without fetching what it references", async () => {
    const image = await downloadImage(`${server.origin}/leaky.svg`, { allowPrivate: true });
    expect(image?.mime).toBe("image/png");
    expect(leaks.requests).toEqual([]);
  });

  it("handles an SVG declaring a million pixels a side, at a bounded size", async () => {
    const started = Date.now();
    const image = await downloadImage(`${server.origin}/giant.svg`, { allowPrivate: true });
    expect(Date.now() - started).toBeLessThan(5_000);
    if (image) expect(Math.max(image.width, image.height)).toBeLessThanOrEqual(1024);
  });

  it("survives an SVG built on nested XML entities", async () => {
    const started = Date.now();
    const image = await downloadImage(`${server.origin}/entities.svg`, { allowPrivate: true });
    expect(Date.now() - started).toBeLessThan(5_000);
    if (image) expect(image.mime).toBe("image/png");
  });
});
