import type http from "node:http";
import zlib from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetEnvCache } from "@/server/env";
import { isBlockedAddress, safeFetch, ScrapeError, type ResolvedAddress, type Resolver, type ScrapeErrorCode } from "@/server/scrape/fetch";
import { startServer, type FixtureServer } from "./helpers";

/**
 * Attacks on the server-side request forgery boundary that the basic suite in fetch.test.ts
 * does not already make. Every refusal is checked to happen before any connection.
 */

async function failure(promise: Promise<unknown>): Promise<ScrapeError> {
  const outcome = await promise.then(
    () => new Error("expected the fetch to fail"),
    (err: unknown) => err,
  );
  if (outcome instanceof ScrapeError) return outcome;
  throw outcome instanceof Error ? outcome : new Error(`expected a ScrapeError, got ${String(outcome)}`);
}

async function expectCode(promise: Promise<unknown>, code: ScrapeErrorCode): Promise<ScrapeError> {
  const error = await failure(promise);
  expect(error.code).toBe(code);
  return error;
}

/** A resolver that must never be asked: literal addresses and blocked names are refused before DNS. */
function untouchedResolver(): Resolver & { calls: string[] } {
  const calls: string[] = [];
  return Object.assign(
    async (hostname: string): Promise<ResolvedAddress[]> => {
      calls.push(hostname);
      return [{ address: "93.184.215.14", family: 4 }];
    },
    { calls },
  );
}

/** Messages reach the contractor: they must not name addresses, ports, system error codes or stack frames. */
function expectSafeMessage(error: ScrapeError): void {
  expect(error.message).toMatch(/^[a-z_]+: [A-Z][^\n]*$/);
  expect(error.message).not.toMatch(/\d+\.\d+\.\d+\.\d+|::|E[A-Z]{3,}|\bat\s+\S+\s*\(|:\d{2,5}\b/);
}

describe("safeFetch refuses every other spelling of an internal address", () => {
  it.each([
    ["octal dotted", "http://0177.0.0.1/"],
    ["octal whole number", "http://017700000001/"],
    ["hex whole number", "http://0x7f000001/"],
    ["hex shorthand", "http://0x7f.1/"],
    ["decimal", "http://2130706433/"],
    ["two-part shorthand", "http://127.1/"],
    ["zero", "http://0/"],
    ["0.0.0.0", "http://0.0.0.0/"],
    ["full-width dots", "http://127。0。0。1/"],
    ["IPv6 loopback, long form", "http://[0:0:0:0:0:0:0:1]/"],
    ["IPv4-mapped in hex", "http://[::ffff:7f00:1]/"],
    ["IPv4-mapped, long form", "http://[0:0:0:0:0:ffff:7f00:1]/"],
    ["IPv4-compatible (deprecated)", "http://[::127.0.0.1]/"],
    ["NAT64 of loopback", "http://[64:ff9b::7f00:1]/"],
    ["6to4 of a private address", "http://[2002:a00:1::]/"],
    ["Teredo", "http://[2001::1]/"],
    ["unique local fd00::/8", "http://[fd00::1]/"],
    ["unspecified ::", "http://[::]/"],
    ["link-local", "http://[fe80::1]/"],
    ["metadata service in decimal", "http://2852039166/"],
  ])("%s (%s)", async (_label, url) => {
    const resolver = untouchedResolver();
    const error = await expectCode(safeFetch(url, { resolver }), "blocked");
    expect(resolver.calls).toEqual([]);
    expectSafeMessage(error);
  });

  it.each([
    "http://LOCALHOST./",
    "http://LocalHost/",
    "http://localhost.localdomain/",
    "http://foo.localhost./",
    "http://Metadata.Google.Internal./computeMetadata/v1/",
    "http://metadata/",
    "http://nas.home.arpa/",
    "http://ip6-localhost/",
  ])("host name %s is refused without a DNS lookup", async (url) => {
    const resolver = untouchedResolver();
    await expectCode(safeFetch(url, { resolver }), "blocked");
    expect(resolver.calls).toEqual([]);
  });

  it.each(["http://public.example@127.0.0.1/", "http://public.example:443@127.0.0.1/", "http://user:pass@93.184.215.14/"])("userinfo in %s is refused", async (url) => {
    const resolver = untouchedResolver();
    await expectCode(safeFetch(url, { resolver }), "invalid_url");
    expect(resolver.calls).toEqual([]);
  });

  it.each(["file:///etc/passwd", "gopher://93.184.215.14:70/_GET", "ftp://93.184.215.14/", "data:text/html,<h1>x</h1>", "javascript:alert(1)", "ws://93.184.215.14/", "dict://93.184.215.14:11211/"])(
    "scheme of %s is refused",
    async (url) => {
      const resolver = untouchedResolver();
      await expectCode(safeFetch(url, { resolver }), "invalid_url");
      expect(resolver.calls).toEqual([]);
    },
  );

  it.each([21, 22, 25, 3306, 5000, 5432, 6379, 11211])("port %i is refused for a public address", async (port) => {
    const resolver = untouchedResolver();
    await expectCode(safeFetch(`http://93.184.215.14:${port}/`, { resolver }), "blocked");
    await expectCode(safeFetch(`http://contractor-site.com:${port}/`, { resolver }), "blocked");
    expect(resolver.calls).toEqual([]);
  });

  it("refuses a name whose DNS answer carries a scoped link-local address", async () => {
    const resolver: Resolver = async () => [{ address: "fe80::1%eth0", family: 6 }];
    await expectCode(safeFetch("http://scoped.contractor-site.com/", { resolver }), "blocked");
  });

  it("refuses when any one of several A and AAAA records is internal, whatever its position", async () => {
    for (const answers of [
      ["93.184.215.14", "93.184.215.15", "10.0.0.1"],
      ["::1", "93.184.215.14"],
      ["2606:4700:4700::1111", "fd00::5"],
    ]) {
      const resolver: Resolver = async () => answers.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
      await expectCode(safeFetch("http://multi.contractor-site.com/", { resolver }), "blocked");
    }
  });

  it("treats an empty DNS answer and a resolver crash as network errors without details", async () => {
    const error = await expectCode(safeFetch("http://empty.contractor-site.com/", { resolver: async () => [] }), "network");
    expectSafeMessage(error);
    const crash = await expectCode(
      safeFetch("http://crash.contractor-site.com/", {
        resolver: async () => {
          throw new Error("connect ECONNREFUSED 10.0.0.53:53");
        },
      }),
      "network",
    );
    expectSafeMessage(crash);
  });

  it("classifies the documentation and translation ranges as blocked and ordinary unicast as public", () => {
    for (const address of ["::ffff:0:7f00:1", "64:ff9b:1::a00:1", "2001:db8::1", "fec0::1", "ff02::1", "198.18.0.1", "192.0.2.10", "240.0.0.1"]) {
      expect(isBlockedAddress(address)).toBe(true);
    }
    for (const address of ["1.1.1.1", "2a00:1450:4001:81c::200e", "::ffff:808:808"]) {
      expect(isBlockedAddress(address)).toBe(false);
    }
  });
});

describe("safeFetch against hostile servers", () => {
  let site: FixtureServer;
  let internal: FixtureServer;
  const timers: NodeJS.Timeout[] = [];

  beforeAll(async () => {
    internal = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("internal secret");
    });
    site = await startServer((req: http.IncomingMessage, res: http.ServerResponse) => {
      const url = new URL(req.url ?? "/", "http://fixture");
      const hop = url.pathname.match(/^\/hops\/(\d+)\/(.+)$/);
      if (hop) {
        // Redirects through the fixture itself, then to the given target on the last hop.
        const left = Number(hop[1]);
        const target = decodeURIComponent(hop[2]!);
        res.writeHead(302, { location: left > 1 ? `/hops/${left - 1}/${encodeURIComponent(target)}` : target });
        return res.end();
      }
      switch (url.pathname) {
        case "/loop":
          res.writeHead(302, { location: "/loop" });
          return res.end();
        case "/ping":
          res.writeHead(302, { location: "/pong" });
          return res.end();
        case "/pong":
          res.writeHead(301, { location: "/ping" });
          return res.end();
        case "/endless": {
          // No Content-Length and no end: only the size cap can stop it.
          res.writeHead(200, { "content-type": "text/html" });
          const chunk = Buffer.alloc(64 * 1024, 0x61);
          const pump = () => {
            while (res.write(chunk)) {
              if (res.destroyed) return;
            }
          };
          res.on("drain", pump);
          pump();
          return;
        }
        case "/trickle": {
          // A byte every 50 ms: never idle long enough for a per-chunk timeout.
          res.writeHead(200, { "content-type": "text/html" });
          const timer = setInterval(() => {
            if (res.destroyed) return clearInterval(timer);
            res.write("a");
          }, 50);
          timers.push(timer);
          return;
        }
        case "/slow-hop": {
          const step = Number(url.searchParams.get("n") ?? "0");
          const timer = setTimeout(() => {
            res.writeHead(302, { location: `/slow-hop?n=${step + 1}` });
            res.end();
          }, 150);
          timers.push(timer);
          return;
        }
        case "/huge-header":
          res.writeHead(200, { "content-type": "text/html", "x-padding": "a".repeat(64 * 1024) });
          return res.end("<p>never read</p>");
        case "/many-headers": {
          const headers: Record<string, string> = { "content-type": "text/html" };
          for (let i = 0; i < 2000; i++) headers[`x-h${i}`] = "aaaaaaaaaa";
          res.writeHead(200, headers);
          return res.end("<p>never read</p>");
        }
        case "/brotli-bomb":
          res.writeHead(200, { "content-type": "text/html", "content-encoding": "br" });
          return res.end(zlib.brotliCompressSync(Buffer.alloc(32 * 1024 * 1024)));
        case "/deflate-bomb":
          res.writeHead(200, { "content-type": "text/html", "content-encoding": "deflate" });
          return res.end(zlib.deflateSync(Buffer.alloc(32 * 1024 * 1024)));
        case "/double-gzip-bomb":
          res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip, gzip" });
          return res.end(zlib.gzipSync(zlib.gzipSync(Buffer.alloc(64 * 1024 * 1024))));
        case "/unknown-encoding":
          res.writeHead(200, { "content-type": "text/html", "content-encoding": "compress" });
          return res.end("x");
        case "/corrupt-gzip":
          res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
          return res.end(Buffer.from("not gzip at all"));
        default:
          res.writeHead(404);
          return res.end();
      }
    });
  });

  afterAll(async () => {
    for (const timer of timers) clearInterval(timer);
    await site.close();
    await internal.close();
  });

  it("refuses an internal address reached by a redirect at the first hop, before connecting", async () => {
    await expectCode(safeFetch(`${site.origin}/hops/1/${encodeURIComponent(`${internal.origin}/`)}`, { allowPrivate: "first-hop" }), "blocked");
    expect(internal.requests).toEqual([]);
  });

  it("refuses a scheme change to file: at the fifth hop", async () => {
    const before = site.requests.length;
    await expectCode(safeFetch(`${site.origin}/hops/5/${encodeURIComponent("file:///etc/passwd")}`, { allowPrivate: true }), "invalid_url");
    expect(site.requests.length - before).toBe(5);
  });

  it("refuses a redirect to gopher: and to userinfo tricks at the fifth hop", async () => {
    await expectCode(safeFetch(`${site.origin}/hops/5/${encodeURIComponent("gopher://127.0.0.1:6379/_FLUSHALL")}`, { allowPrivate: true }), "invalid_url");
    await expectCode(safeFetch(`${site.origin}/hops/5/${encodeURIComponent(`http://public.example@127.0.0.1:${internal.port}/`)}`, { allowPrivate: true }), "invalid_url");
    expect(internal.requests).toEqual([]);
  });

  it("gives up on a redirect to itself and on a two-page loop after five hops", async () => {
    const before = site.requests.length;
    const self = await expectCode(safeFetch(`${site.origin}/loop`, { allowPrivate: true }), "http_error");
    expect(self.reason).toMatch(/too many/);
    await expectCode(safeFetch(`${site.origin}/ping`, { allowPrivate: true }), "http_error");
    // Six requests per attempt: the original and five redirects.
    expect(site.requests.length - before).toBe(12);
  });

  it("resolves each hop once and connects to that answer, so a second DNS answer cannot rebind it", async () => {
    let calls = 0;
    // The first answer is the fixture; any later answer would be unreachable and fail the fetch.
    const resolver: Resolver = async () => [{ address: calls++ === 0 ? "127.0.0.1" : "10.255.255.1", family: 4 }];
    const result = await safeFetch(`http://rebind.contractor-site.test:${site.port}/hops/1/${encodeURIComponent(`${internal.origin}/`)}`, { allowPrivate: true, resolver, timeoutMs: 3_000 });
    expect(result.body.toString()).toBe("internal secret");
    expect(calls).toBe(1);
    internal.requests.length = 0;
  });

  it("stops a response without Content-Length that never ends at the size cap", async () => {
    const started = Date.now();
    await expectCode(safeFetch(`${site.origin}/endless`, { allowPrivate: true, maxBytes: 512 * 1024, timeoutMs: 5_000 }), "too_large");
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it("applies the timeout to the whole response, so a body trickled byte by byte still times out", async () => {
    const started = Date.now();
    await expectCode(safeFetch(`${site.origin}/trickle`, { allowPrivate: true, timeoutMs: 400 }), "timeout");
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it("applies the timeout across redirects, not per hop", async () => {
    const started = Date.now();
    // Each hop answers in 150 ms, well under the limit, but five of them do not fit in 500 ms.
    await expectCode(safeFetch(`${site.origin}/slow-hop`, { allowPrivate: true, timeoutMs: 500 }), "timeout");
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it.each(["/huge-header", "/many-headers"])("refuses oversized response headers (%s) as a network error", async (path) => {
    const error = await expectCode(safeFetch(`${site.origin}${path}`, { allowPrivate: true }), "network");
    expectSafeMessage(error);
  });

  it.each(["/brotli-bomb", "/deflate-bomb", "/double-gzip-bomb"])("refuses %s by the decompressed size", async (path) => {
    const started = Date.now();
    await expectCode(safeFetch(`${site.origin}${path}`, { allowPrivate: true, maxBytes: 1024 * 1024 }), "too_large");
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it.each(["/unknown-encoding", "/corrupt-gzip"])("reports %s as undecodable without details", async (path) => {
    const error = await expectCode(safeFetch(`${site.origin}${path}`, { allowPrivate: true }), "network");
    expectSafeMessage(error);
  });

  describe("outside NODE_ENV=test", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      resetEnvCache();
    });

    it.each(["production", "development"])("ignores allowPrivate and first-hop in %s", async (mode) => {
      vi.stubEnv("NODE_ENV", mode);
      resetEnvCache();
      await expectCode(safeFetch(`${internal.origin}/`, { allowPrivate: true }), "blocked");
      await expectCode(safeFetch(`${internal.origin}/`, { allowPrivate: "first-hop" }), "blocked");
      expect(internal.requests).toEqual([]);
    });
  });
});
