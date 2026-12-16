import zlib from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCache } from "@/server/env";
import { isBlockedAddress, safeFetch, ScrapeError, type ResolvedAddress, type Resolver, type ScrapeErrorCode } from "@/server/scrape/fetch";
import { closedPort, startServer, type FixtureServer } from "./helpers";

async function failure(promise: Promise<unknown>): Promise<ScrapeError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof ScrapeError) return err;
    throw new Error(`expected a ScrapeError, got ${String(err)}`);
  }
  throw new Error("expected the fetch to fail");
}

async function expectCode(promise: Promise<unknown>, code: ScrapeErrorCode): Promise<ScrapeError> {
  const error = await failure(promise);
  expect(error.code).toBe(code);
  return error;
}

/** A DNS stub: names map to fixed answers and every lookup is recorded. */
function stubResolver(table: Record<string, string[]>): Resolver & { calls: string[] } {
  const calls: string[] = [];
  const resolver = async (hostname: string): Promise<ResolvedAddress[]> => {
    calls.push(hostname);
    const answers = table[hostname];
    if (!answers) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
    return answers.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };
  return Object.assign(resolver, { calls });
}

const PUBLIC_DNS = stubResolver({});

describe("safeFetch refuses addresses that are not public websites", () => {
  it.each([
    ["ftp://example.com/file", "invalid_url"],
    ["javascript:alert(1)", "invalid_url"],
    ["file:///etc/passwd", "invalid_url"],
    ["not a url", "invalid_url"],
    ["https://user:secret@example.com/", "invalid_url"],
    ["https://admin@example.com/", "invalid_url"],
  ] as const)("%s is %s", async (url, code) => {
    await expectCode(safeFetch(url, { resolver: PUBLIC_DNS }), code);
  });

  it.each(["http://93.184.215.14:22/", "http://93.184.215.14:6379/", "https://93.184.215.14:9200/", "http://93.184.215.14:0/"])("port in %s is blocked", async (url) => {
    await expectCode(safeFetch(url, { resolver: PUBLIC_DNS }), "blocked");
  });

  it.each([
    "http://localhost/",
    "http://LOCALHOST./",
    "http://api.localhost/",
    "http://metadata.google.internal/",
    "http://printer.local/",
    "http://router.lan/",
  ])("host name %s is blocked without a DNS lookup", async (url) => {
    const resolver = stubResolver({});
    await expectCode(safeFetch(url, { resolver }), "blocked");
    expect(resolver.calls).toEqual([]);
  });

  it.each([
    ["loopback", "http://127.0.0.1/"],
    ["loopback, other address", "http://127.8.9.10/"],
    ["loopback as a decimal number", "http://2130706433/"],
    ["loopback in hex shorthand", "http://0x7f.1/"],
    ["private 10/8", "http://10.0.0.8/"],
    ["private 172.16/12 low end", "http://172.16.0.1/"],
    ["private 172.16/12 high end", "http://172.31.255.254/"],
    ["private 192.168/16", "http://192.168.1.1/"],
    ["link-local", "http://169.254.10.20/"],
    ["cloud metadata service", "http://169.254.169.254/latest/meta-data/"],
    ["carrier-grade NAT", "http://100.64.0.1/"],
    ["carrier-grade NAT high end", "http://100.127.255.254/"],
    ["multicast", "http://224.0.0.251/"],
    ["broadcast", "http://255.255.255.255/"],
    ["unspecified", "http://0.0.0.0/"],
    ["IPv6 loopback", "http://[::1]/"],
    ["IPv6 unspecified", "http://[::]/"],
    ["IPv6 link-local", "http://[fe80::1]/"],
    ["IPv6 unique local fc00::/7", "http://[fc00::1]/"],
    ["IPv6 unique local fd00::/8", "http://[fd12:3456::1]/"],
    ["IPv6 multicast", "http://[ff02::1]/"],
    ["IPv4-mapped loopback", "http://[::ffff:127.0.0.1]/"],
    ["IPv4-mapped private", "http://[::ffff:10.0.0.1]/"],
    ["IPv4-mapped metadata service", "http://[::ffff:169.254.169.254]/"],
  ])("%s (%s) is blocked", async (_label, url) => {
    await expectCode(safeFetch(url, { resolver: PUBLIC_DNS }), "blocked");
  });

  it("blocks a public-looking name that resolves to a private address", async () => {
    const resolver = stubResolver({ "intranet.contractor-site.com": ["10.20.30.40"] });
    await expectCode(safeFetch("https://intranet.contractor-site.com/", { resolver }), "blocked");
    expect(resolver.calls).toEqual(["intranet.contractor-site.com"]);
  });

  it("blocks a name that resolves to the metadata service over IPv6-mapped IPv4", async () => {
    const resolver = stubResolver({ "meta.contractor-site.com": ["::ffff:169.254.169.254"] });
    await expectCode(safeFetch("http://meta.contractor-site.com/", { resolver }), "blocked");
  });

  it("blocks a name with one public and one private answer instead of picking the public one", async () => {
    const resolver = stubResolver({ "mixed.contractor-site.com": ["93.184.215.14", "127.0.0.1"] });
    await expectCode(safeFetch("http://mixed.contractor-site.com/", { resolver }), "blocked");
  });

  it("reports a name that does not resolve as a network problem, not a raw DNS error", async () => {
    const error = await expectCode(safeFetch("https://no-such-host.contractor-site.com/", { resolver: stubResolver({}) }), "network");
    expect(error.message).not.toMatch(/ENOTFOUND|getaddrinfo/);
  });

  it("classifies addresses", () => {
    expect(isBlockedAddress("8.8.8.8")).toBe(false);
    expect(isBlockedAddress("2606:4700:4700::1111")).toBe(false);
    expect(isBlockedAddress("172.32.0.1")).toBe(false);
    expect(isBlockedAddress("100.128.0.1")).toBe(false);
    expect(isBlockedAddress("172.20.1.1")).toBe(true);
    expect(isBlockedAddress("not-an-ip")).toBe(true);
  });

  it("marks refusals as not worth retrying and keeps the code in the message", async () => {
    const error = await expectCode(safeFetch("http://127.0.0.1/", { resolver: PUBLIC_DNS }), "blocked");
    expect(error.noRetry).toBe(true);
    expect(error.message).toMatch(/^blocked: /);
  });
});

describe("safeFetch against local fixture servers", () => {
  let site: FixtureServer;
  let internal: FixtureServer;

  beforeAll(async () => {
    internal = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("internal secret");
    });
    site = await startServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://fixture");
      const send = (status: number, headers: Record<string, string>, body?: string | Buffer) => {
        res.writeHead(status, headers);
        res.end(body);
      };
      switch (url.pathname) {
        case "/hello":
          return send(200, { "content-type": "text/html; charset=utf-8" }, "<h1>Hello</h1>");
        case "/to-internal-literal":
          return send(302, { location: `${internal.origin}/` });
        case "/to-internal-port-80":
          return send(301, { location: "http://127.0.0.1/admin" });
        case "/to-internal-name":
          return send(302, { location: "http://intranet.contractor-site.com/" });
        case "/to-file":
          return send(302, { location: "file:///etc/passwd" });
        case "/no-location":
          return send(302, {});
        case "/missing":
          return send(404, { "content-type": "text/html" }, "<h1>Not found</h1>");
        case "/big":
          res.writeHead(200, { "content-type": "text/html" });
          for (let i = 0; i < 40; i++) res.write(Buffer.alloc(64 * 1024, 0x61));
          return res.end();
        case "/gzip-bomb":
          return send(200, { "content-type": "text/html", "content-encoding": "gzip" }, zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024)));
        case "/gzip":
          return send(200, { "content-type": "text/html", "content-encoding": "gzip" }, zlib.gzipSync("<p>gzip body</p>"));
        case "/br":
          return send(200, { "content-type": "text/html", "content-encoding": "br" }, zlib.brotliCompressSync("<p>brotli body</p>"));
        case "/deflate":
          return send(200, { "content-type": "text/html", "content-encoding": "deflate" }, zlib.deflateSync("<p>deflate body</p>"));
        case "/raw-deflate":
          return send(200, { "content-type": "text/html", "content-encoding": "deflate" }, zlib.deflateRawSync("<p>raw deflate body</p>"));
        case "/hang":
          // Never answers.
          return;
        case "/drip":
          res.writeHead(200, { "content-type": "text/html" });
          res.write("<p>first chunk");
          // The rest never arrives.
          return;
        default: {
          const hop = url.pathname.match(/^\/chain\/(\d+)\/(\d+)$/);
          if (hop) {
            const [at, total] = [Number(hop[1]), Number(hop[2])];
            if (at < total) return send(302, { location: `/chain/${at + 1}/${total}` });
            return send(200, { "content-type": "text/html" }, `<p>arrived after ${total}</p>`);
          }
          return send(404, {}, "");
        }
      }
    });
  });

  afterAll(async () => {
    await site.close();
    await internal.close();
  });

  it("refuses the fixture server without the test escape hatch", async () => {
    await expectCode(safeFetch(`${site.origin}/hello`), "blocked");
  });

  it("fetches a page and sends a browser-like User-Agent and Accept header", async () => {
    const result = await safeFetch(`${site.origin}/hello#section`, { allowPrivate: true });
    expect(result).toMatchObject({ status: 200, finalUrl: `${site.origin}/hello`, contentType: "text/html; charset=utf-8" });
    expect(result.body.toString()).toBe("<h1>Hello</h1>");
    const request = site.requests.findLast((r) => r.path === "/hello")!;
    expect(request.headers["user-agent"]).toMatch(/^Mozilla\/5\.0 .*Chrome\/\d+/);
    expect(request.headers.accept).toMatch(/^text\/html/);
    expect(request.headers["accept-encoding"]).toBe("gzip, deflate, br");
  });

  it("connects to the address the resolver validated, never to a second lookup", async () => {
    const resolver = stubResolver({ "fixture.contractor-site.test": ["127.0.0.1"] });
    // The system resolver cannot answer for this name, so a successful fetch proves the pinned address was used.
    const result = await safeFetch(`http://fixture.contractor-site.test:${site.port}/hello`, { allowPrivate: true, resolver });
    expect(result.body.toString()).toBe("<h1>Hello</h1>");
    expect(resolver.calls).toEqual(["fixture.contractor-site.test"]);
    expect(site.requests.findLast((r) => r.path === "/hello")!.headers.host).toBe(`fixture.contractor-site.test:${site.port}`);
  });

  it("re-validates redirects: a public first hop cannot lead to 127.0.0.1", async () => {
    await expectCode(safeFetch(`${site.origin}/to-internal-literal`, { allowPrivate: "first-hop" }), "blocked");
    await expectCode(safeFetch(`${site.origin}/to-internal-port-80`, { allowPrivate: "first-hop" }), "blocked");
    expect(internal.requests).toEqual([]);
  });

  it("re-validates redirects to a name that resolves to a private address", async () => {
    const resolver = stubResolver({ "intranet.contractor-site.com": ["127.0.0.1"] });
    await expectCode(safeFetch(`${site.origin}/to-internal-name`, { allowPrivate: "first-hop", resolver }), "blocked");
    expect(resolver.calls).toEqual(["intranet.contractor-site.com"]);
  });

  it("follows the same redirect when every hop is allowed, so the refusal above is the address check", async () => {
    const result = await safeFetch(`${site.origin}/to-internal-literal`, { allowPrivate: true });
    expect(result.body.toString()).toBe("internal secret");
    expect(result.finalUrl).toBe(`${internal.origin}/`);
    internal.requests.length = 0;
  });

  it("refuses redirects to other schemes and redirects without a target", async () => {
    await expectCode(safeFetch(`${site.origin}/to-file`, { allowPrivate: true }), "invalid_url");
    await expectCode(safeFetch(`${site.origin}/no-location`, { allowPrivate: true }), "http_error");
  });

  it("follows at most 5 redirects", async () => {
    const result = await safeFetch(`${site.origin}/chain/0/5`, { allowPrivate: true });
    expect(result.body.toString()).toBe("<p>arrived after 5</p>");
    expect(result.finalUrl).toBe(`${site.origin}/chain/5/5`);
    const error = await expectCode(safeFetch(`${site.origin}/chain/0/6`, { allowPrivate: true }), "http_error");
    expect(error.reason).toMatch(/redirected too many times/);
  });

  it("turns error statuses into http_error with the status", async () => {
    const error = await expectCode(safeFetch(`${site.origin}/missing`, { allowPrivate: true }), "http_error");
    expect(error.status).toBe(404);
    expect(error.noRetry).toBe(false);
  });

  it("aborts bodies over the size limit while streaming", async () => {
    await expectCode(safeFetch(`${site.origin}/big`, { allowPrivate: true, maxBytes: 256 * 1024 }), "too_large");
    const result = await safeFetch(`${site.origin}/big`, { allowPrivate: true });
    expect(result.body.length).toBe(40 * 64 * 1024);
  });

  it("applies the size limit to the decompressed body, so a gzip bomb is refused", async () => {
    await expectCode(safeFetch(`${site.origin}/gzip-bomb`, { allowPrivate: true, maxBytes: 1024 * 1024 }), "too_large");
  });

  it.each([
    ["/gzip", "<p>gzip body</p>"],
    ["/br", "<p>brotli body</p>"],
    ["/deflate", "<p>deflate body</p>"],
    ["/raw-deflate", "<p>raw deflate body</p>"],
  ])("decodes %s", async (path, body) => {
    const result = await safeFetch(`${site.origin}${path}`, { allowPrivate: true });
    expect(result.body.toString()).toBe(body);
  });

  it("times out a server that never answers", async () => {
    const started = Date.now();
    await expectCode(safeFetch(`${site.origin}/hang`, { allowPrivate: true, timeoutMs: 300 }), "timeout");
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("times out a body that stops half-way", async () => {
    const started = Date.now();
    await expectCode(safeFetch(`${site.origin}/drip`, { allowPrivate: true, timeoutMs: 300 }), "timeout");
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("reports a refused connection as a network error", async () => {
    const port = await closedPort();
    const error = await expectCode(safeFetch(`http://127.0.0.1:${port}/`, { allowPrivate: true }), "network");
    expect(error.message).not.toMatch(/ECONNREFUSED/);
  });

  it("reports a TLS handshake against a plain HTTP server as a network error", async () => {
    await expectCode(safeFetch(`https://127.0.0.1:${site.port}/hello`, { allowPrivate: true, timeoutMs: 3_000 }), "network");
  });

  describe("outside NODE_ENV=test", () => {
    afterEach(() => {
      process.env.NODE_ENV = "test";
      resetEnvCache();
    });

    it("ignores allowPrivate", async () => {
      process.env.NODE_ENV = "development";
      resetEnvCache();
      await expectCode(safeFetch(`${site.origin}/hello`, { allowPrivate: true }), "blocked");
    });
  });
});
