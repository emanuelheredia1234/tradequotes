import "server-only";
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { isTest } from "@/server/env";

/**
 * Outbound fetch for URLs typed by users. This is the server-side request forgery
 * boundary of the app: nothing else may fetch a contractor-supplied URL.
 */

export type ScrapeErrorCode =
  | "blocked"
  | "timeout"
  | "too_large"
  | "http_error"
  | "network"
  | "invalid_url";

export class ScrapeError extends Error {
  readonly code: ScrapeErrorCode;
  /** The explanation without the code prefix. */
  readonly reason: string;
  /** HTTP status for `http_error`, when the server answered at all. */
  readonly status: number | null;
  /** Read by the job queue: asking again cannot turn a refused or malformed address into a readable one. */
  readonly noRetry: boolean;

  constructor(
    code: ScrapeErrorCode,
    reason: string,
    status: number | null = null,
  ) {
    // The code leads the message because failed jobs keep only the message, and the onboarding UI maps it by code.
    super(`${code}: ${reason}`);
    this.name = "ScrapeError";
    this.code = code;
    this.reason = reason;
    this.status = status;
    this.noRetry = code === "blocked" || code === "invalid_url";
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface SafeFetchOptions {
  /** Maximum decoded body size. */
  maxBytes?: number;
  /** Budget for the whole call, redirects included. */
  timeoutMs?: number;
  accept?: string;
  /**
   * Test-only escape hatch so fixtures on 127.0.0.1 and random ports are reachable.
   * `"first-hop"` lifts the checks for the requested URL but not for redirects it
   * returns. Ignored unless NODE_ENV is "test".
   */
  allowPrivate?: boolean | "first-hop";
  /** Replaces DNS resolution. The addresses it returns go through the same checks. */
  resolver?: Resolver;
}

export interface SafeFetchResult {
  status: number;
  finalUrl: string;
  contentType: string;
  body: Buffer;
}

const DEFAULT_MAX_BYTES = 3 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 5;
const MAX_HEADER_BYTES = 16 * 1024;
const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DEFAULT_ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "ip6-localhost",
  "ip6-loopback",
  "broadcasthost",
]);
const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".lan",
  ".home.arpa",
  ".intranet",
  ".corp",
];

/** Everything that is not ordinary public unicast space. IPv4-mapped IPv6 is matched against the IPv4 rules by BlockList. */
const blockedAddresses = buildBlockList();

function buildBlockList(): BlockList {
  const list = new BlockList();
  const v4: [string, number][] = [
    ["0.0.0.0", 8], // unspecified / "this network"
    ["10.0.0.0", 8],
    ["100.64.0.0", 10], // carrier-grade NAT
    ["127.0.0.0", 8],
    ["169.254.0.0", 16], // link-local, includes the 169.254.169.254 metadata service
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4], // multicast
    ["240.0.0.0", 4], // reserved, includes 255.255.255.255
  ];
  const v6: [string, number][] = [
    // Unspecified, loopback and the deprecated IPv4-compatible form (::127.0.0.1), which some stacks still route to IPv4.
    ["::", 96],
    ["::ffff:0:0:0", 96], // IPv4-translated (SIIT)
    ["64:ff9b::", 96], // NAT64 can be routed to internal IPv4
    ["64:ff9b:1::", 48], // local-use NAT64
    ["100::", 64],
    ["2001::", 32], // Teredo embeds an IPv4 server and client address
    ["2001:db8::", 32],
    ["2002::", 16], // 6to4 embeds an arbitrary IPv4 address
    ["fc00::", 7], // unique local
    ["fe80::", 10], // link-local
    ["fec0::", 10], // deprecated site-local
    ["ff00::", 8], // multicast
  ];
  for (const [net, prefix] of v4) list.addSubnet(net, prefix, "ipv4");
  for (const [net, prefix] of v6) list.addSubnet(net, prefix, "ipv6");
  return list;
}

/** True when the address is loopback, private, link-local or otherwise not public unicast. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  return blockedAddresses.check(address, family === 4 ? "ipv4" : "ipv6");
}

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  // A single-label name ("metadata", "intranet") is completed with the server's DNS search domains, so it names an internal host.
  if (isIP(host) === 0 && !host.includes(".")) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  return BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

const systemResolver: Resolver = async (hostname) => {
  const found = await dnsLookup(hostname, { all: true, verbatim: true });
  return found.map((entry) => ({
    address: entry.address,
    family: entry.family === 6 ? 6 : 4,
  }));
};

function parseTarget(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ScrapeError(
      "invalid_url",
      "That does not look like a web address",
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ScrapeError(
      "invalid_url",
      "Only http and https addresses can be read",
    );
  }
  if (url.username || url.password) {
    throw new ScrapeError(
      "invalid_url",
      "Addresses with a user name or password are not supported",
    );
  }
  if (!url.hostname)
    throw new ScrapeError("invalid_url", "The address has no host name");
  return url;
}

function portOf(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

/** WHATWG URLs keep IPv6 literals in brackets and may carry a trailing root dot. */
function bareHostname(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

class Deadline {
  private readonly endsAt: number;

  constructor(timeoutMs: number) {
    this.endsAt = Date.now() + timeoutMs;
  }

  remaining(): number {
    const left = this.endsAt - Date.now();
    if (left <= 0)
      throw new ScrapeError("timeout", "The website took too long to respond");
    return left;
  }

  /** Rejects with a timeout error if the promise outlives the deadline. */
  async race<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new ScrapeError("timeout", "The website took too long to respond"),
          ),
        this.remaining(),
      );
    });
    try {
      return await Promise.race([work, expired]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Resolves the host once and returns the single address the connection must use.
 * Every resolved address has to be public: a name that answers with one public and
 * one private record is treated as hostile rather than picked from.
 */
async function resolveTarget(
  url: URL,
  unrestricted: boolean,
  resolver: Resolver,
  deadline: Deadline,
): Promise<ResolvedAddress> {
  const host = bareHostname(url);
  if (!unrestricted) {
    if (!ALLOWED_PORTS.has(portOf(url)))
      throw new ScrapeError("blocked", "That port is not allowed");
    if (isBlockedHostname(host))
      throw new ScrapeError("blocked", "That address is not a public website");
  }

  const literal = isIP(host);
  let addresses: ResolvedAddress[];
  if (literal !== 0) {
    addresses = [{ address: host, family: literal === 6 ? 6 : 4 }];
  } else {
    try {
      addresses = await deadline.race(resolver(host));
    } catch (err) {
      if (err instanceof ScrapeError) throw err;
      throw new ScrapeError(
        "network",
        "The website address could not be found",
      );
    }
  }
  if (addresses.length === 0)
    throw new ScrapeError("network", "The website address could not be found");
  if (
    !unrestricted &&
    addresses.some((entry) => isBlockedAddress(entry.address))
  ) {
    throw new ScrapeError("blocked", "That address is not a public website");
  }
  // IPv4 first: many small hosts publish AAAA records that do not actually answer.
  return addresses.find((entry) => entry.family === 4) ?? addresses[0]!;
}

/**
 * A lookup that only ever answers with the address validated above, so a second DNS
 * answer (rebinding) cannot move the connection somewhere else.
 */
function pinnedLookup(target: ResolvedAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all)
      callback(null, [{ address: target.address, family: target.family }]);
    else callback(null, target.address, target.family);
  };
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function requestOnce(
  url: URL,
  target: ResolvedAddress,
  accept: string,
  maxBytes: number,
  deadline: Deadline,
): Promise<RawResponse> {
  // Read before the socket exists: an expired deadline must not leave a request behind.
  const budget = deadline.remaining();
  return new Promise<RawResponse>((resolve, reject) => {
    let settled = false;
    const transport = url.protocol === "https:" ? https : http;
    let req: http.ClientRequest;
    try {
      req = transport.request(
        {
          protocol: url.protocol,
          hostname: bareHostname(url),
          port: portOf(url),
          path: `${url.pathname}${url.search}`,
          method: "GET",
          // No pooled sockets: a kept-alive connection would skip the pinned lookup.
          agent: false,
          lookup: pinnedLookup(target),
          // Pinned rather than inherited, so a process-wide --max-http-header-size cannot widen it.
          maxHeaderSize: MAX_HEADER_BYTES,
          headers: {
            "user-agent": USER_AGENT,
            accept,
            "accept-language": "en-US,en;q=0.9",
            "accept-encoding": "gzip, deflate, br",
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          // Redirect and error bodies are never used, so do not spend the budget reading them.
          if (REDIRECT_STATUSES.has(status) || status >= 400) {
            res.destroy();
            finish(() =>
              resolve({ status, headers: res.headers, body: Buffer.alloc(0) }),
            );
            return;
          }
          const chunks: Buffer[] = [];
          let received = 0;
          res.on("data", (chunk: Buffer) => {
            received += chunk.length;
            if (received > maxBytes) {
              fail(
                new ScrapeError("too_large", "The page is too large to read"),
              );
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () =>
            finish(() =>
              resolve({
                status,
                headers: res.headers,
                body: Buffer.concat(chunks),
              }),
            ),
          );
          res.on("error", () =>
            fail(
              new ScrapeError(
                "network",
                "The connection to the website was interrupted",
              ),
            ),
          );
          res.on("aborted", () =>
            fail(
              new ScrapeError(
                "network",
                "The connection to the website was interrupted",
              ),
            ),
          );
        },
      );
    } catch {
      // Node validates the options synchronously; whatever it objects to must not escape as a raw error.
      reject(new ScrapeError("network", "The website could not be reached"));
      return;
    }

    const timer = setTimeout(
      () =>
        fail(
          new ScrapeError("timeout", "The website took too long to respond"),
        ),
      budget,
    );

    function finish(settle: () => void) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle();
    }

    function fail(error: ScrapeError) {
      finish(() => reject(error));
      req.destroy();
    }

    req.on("error", () =>
      fail(new ScrapeError("network", "The website could not be reached")),
    );
    req.end();
  });
}

const gunzip = promisify(zlib.gunzip);
const inflate = promisify(zlib.inflate);
const inflateRaw = promisify(zlib.inflateRaw);
const brotliDecompress = promisify(zlib.brotliDecompress);

/** Undoes Content-Encoding with the size cap applied to the output, so a small compressed bomb cannot expand past it. */
async function decodeBody(
  body: Buffer,
  encodingHeader: string | undefined,
  maxBytes: number,
): Promise<Buffer> {
  const encodings = (encodingHeader ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part && part !== "identity")
    .reverse();
  let current = body;
  for (const encoding of encodings) {
    if (current.length === 0) break;
    try {
      current = await decodeOne(current, encoding, maxBytes);
    } catch (err) {
      if (err instanceof ScrapeError) throw err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ERR_BUFFER_TOO_LARGE")
        throw new ScrapeError("too_large", "The page is too large to read");
      throw new ScrapeError(
        "network",
        "The website sent a response that could not be decoded",
      );
    }
  }
  return current;
}

async function decodeOne(
  body: Buffer,
  encoding: string,
  maxBytes: number,
): Promise<Buffer> {
  const limits = { maxOutputLength: maxBytes };
  if (encoding === "gzip" || encoding === "x-gzip") return gunzip(body, limits);
  if (encoding === "br") return brotliDecompress(body, limits);
  if (encoding === "deflate") {
    // "deflate" should be zlib-wrapped, but some servers send the raw stream. A zlib header has method 8 in the low nibble.
    const wrapped =
      (body[0]! & 0x0f) === 8 && ((body[0]! << 8) | (body[1] ?? 0)) % 31 === 0;
    return wrapped ? inflate(body, limits) : inflateRaw(body, limits);
  }
  throw new ScrapeError(
    "network",
    "The website sent a response that could not be decoded",
  );
}

function headerValue(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/**
 * Fetches a user-supplied URL without letting it reach anything but the public internet.
 * Throws {@link ScrapeError}; never a raw socket error.
 */
export async function safeFetch(
  url: string,
  opts: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const deadline = new Deadline(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const allowPrivate = isTest() ? (opts.allowPrivate ?? false) : false;
  const resolver = opts.resolver ?? systemResolver;

  let current = parseTarget(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const unrestricted =
      allowPrivate === true || (allowPrivate === "first-hop" && hop === 0);
    const target = await resolveTarget(
      current,
      unrestricted,
      resolver,
      deadline,
    );
    const response = await requestOnce(
      current,
      target,
      opts.accept ?? DEFAULT_ACCEPT,
      maxBytes,
      deadline,
    );

    const location = headerValue(response.headers.location);
    if (REDIRECT_STATUSES.has(response.status)) {
      if (!location)
        throw new ScrapeError(
          "http_error",
          "The website redirected without saying where to",
          response.status,
        );
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new ScrapeError(
          "http_error",
          "The website redirected to an invalid address",
          response.status,
        );
      }
      current = parseTarget(next.href);
      continue;
    }
    if (response.status >= 400) {
      throw new ScrapeError(
        "http_error",
        `The website answered with an error (${response.status})`,
        response.status,
      );
    }
    const body = await decodeBody(
      response.body,
      headerValue(response.headers["content-encoding"]),
      maxBytes,
    );
    current.hash = "";
    return {
      status: response.status,
      finalUrl: current.href,
      contentType: headerValue(response.headers["content-type"]).toLowerCase(),
      body,
    };
  }
  throw new ScrapeError("http_error", "The website redirected too many times");
}
