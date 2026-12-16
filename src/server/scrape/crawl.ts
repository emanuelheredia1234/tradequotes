import "server-only";
import { setTimeout as sleep } from "node:timers/promises";
import sharp from "sharp";
import type { Review } from "@/lib/types";
import { errorMessage, logger } from "../log";
import { brandStylesheetUrls, colorsFromCss, colorsFromHtml, colorsFromImage, pickBrandColors, type ColorCandidate } from "./colors";
import { classifySocialUrl, extractPage, loadHtml, normalizeEmail, normalizePhone, siteKey, type LogoCandidate, type PageExtract, type PageLink } from "./extract";
import { safeFetch, ScrapeError, type SafeFetchResult } from "./fetch";
import { allowEverything, parseRobots, type RobotsRules } from "./robots";

/**
 * Reads a handful of pages of a contractor's own website and condenses them into facts
 * for onboarding. No AI here: the snapshot is the input a later step summarises.
 */

const log = logger("scrape");

export interface SiteSnapshot {
  url: string;
  pages: { url: string; kind: string; title: string; text: string }[];
  siteName: string | null;
  description: string | null;
  phones: string[];
  emails: string[];
  addresses: string[];
  socialLinks: Record<string, string>;
  logoCandidates: { url: string; source: string }[];
  images: { url: string; alt: string; page: string }[];
  colors: { primary: string; accent: string } | null;
  /** Verbatim, from structured data or blocks the site marks as testimonials. `rating` is 0 when the site states none. */
  reviews: Review[];
  rating: { value: number; count: number; source: string } | null;
  /** The JSON-LD business objects as published (sanitised). */
  structured: Record<string, unknown>[];
  /** Plain-language notes on what could not be read. */
  warnings: string[];
}

export interface ScanOptions {
  /** Pages to read including the home page. */
  maxPages?: number;
  /** Wall-clock budget for the whole scan, every request and pause included. Can only shorten the default 40 s. */
  budgetMs?: number;
  /** Test-only: reach fixture servers on 127.0.0.1. Ignored outside NODE_ENV=test (see safeFetch). */
  allowPrivate?: boolean;
}

const DEFAULT_MAX_PAGES = 6;
const MAX_PAGES_CEILING = 12;
const TOTAL_BUDGET_MS = 40_000;
const PAGE_TIMEOUT_MS = 12_000;
/** Pause between requests to the same site: it is a small business's server, often shared hosting. */
const POLITE_DELAY_MS = 300;
/** Below this much budget a request would most likely be cut off half-way, so it is not started. */
const MIN_REQUEST_BUDGET_MS = 1_500;
const MAX_STYLESHEETS = 3;
const HTML_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5";

// ───────────────────────────── Choosing pages ─────────────────────────────

interface PageKind {
  kind: string;
  path: RegExp;
  text: RegExp;
}

/** In priority order: what a profile needs most comes first. */
const PAGE_KINDS: PageKind[] = [
  { kind: "services", path: /servic(?!e-?areas?)|what-we-do|solutions/i, text: /\b(services?|what we do|solutions)\b/i },
  { kind: "about", path: /about|our-story|who-we-are|our-team|meet-the/i, text: /\babout\b|our story|who we are|our team|meet the/i },
  { kind: "contact", path: /contact|get-in-touch|reach-us/i, text: /contact|get in touch|reach us/i },
  { kind: "reviews", path: /review|testimonial/i, text: /reviews?|testimonials?|what (our )?(customers|clients|homeowners) say/i },
  { kind: "gallery", path: /galler|project|portfolio|our-work|recent-work|before-(and-)?after/i, text: /galler|projects?|portfolio|our work|recent work|before (and|&) after/i },
  { kind: "service-area", path: /service-?areas?|areas?-(we-)?serve|areas-served|^locations?(-|$)|where-we-work|^cities(-|$)/i, text: /service areas?|areas? (we )?serve|where we work|^(our )?(locations?|cities)$/i },
];

/** Pages that never describe the business: accounts, shop plumbing, legal boilerplate, archives. Legal pages come with suffixes ("privacy-policy"). */
const SKIP_PATH =
  /\/(wp-admin|wp-login|wp-json|login|log-in|sign-?in|sign-?up|register|account|my-account|cart|checkout|basket|sitemap|feed|rss|tag|category|author|search|careers?|jobs?|employment)(\/|\.|$)|\/(privacy|terms|cookie|legal|disclaimer|accessibility)[\w-]*(\/|\.|$)|\/page\/\d+/i;

interface PlannedPage {
  url: string;
  kind: string;
}

function pathDepth(url: URL): number {
  return url.pathname.split("/").filter(Boolean).length;
}

/** One key per page however it is written: with or without "www.", a trailing slash or "index.html". */
function pageKey(url: string): string {
  const parsed = new URL(url);
  const path = parsed.pathname.replace(/\/index\.(html?|php)$/i, "/").replace(/\/+$/, "");
  return `${siteKey(url)}${path}${parsed.search}`;
}

/**
 * Path patterns are tried on one segment at a time, the last segment first: "/about-us/reviews/"
 * is the reviews page and "/locations/austin/" a service-area page. A path match on any segment
 * beats a match on the anchor text, which is often a menu label borrowed from a sibling page.
 */
function classify(link: PageLink): { kind: string; rank: number; byPath: boolean } | null {
  const segments = new URL(link.url).pathname.split("/").filter(Boolean).map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      // Malformed escapes: match against the segment as written.
      return segment;
    }
  });
  for (const segment of segments.reverse()) {
    for (const [rank, entry] of PAGE_KINDS.entries()) {
      if (entry.path.test(segment)) return { kind: entry.kind, rank, byPath: true };
    }
  }
  for (const [rank, entry] of PAGE_KINDS.entries()) {
    if (entry.text.test(link.text)) return { kind: entry.kind, rank, byPath: false };
  }
  return null;
}

/**
 * The pages worth reading after the home page: the best page of each kind first (services,
 * about, contact, reviews, gallery, service area), then further pages of those kinds, then
 * other top-level pages. Shallow paths and path matches beat deep pages and text-only matches.
 */
export function planPages(links: PageLink[], homeUrl: string, limit: number): PlannedPage[] {
  const homeKey = pageKey(homeUrl);
  const seen = new Set<string>([homeKey]);
  const scored: { url: string; kind: string; rank: number; score: number; order: number }[] = [];

  for (const [order, link] of links.entries()) {
    let parsed: URL;
    try {
      parsed = new URL(link.url);
    } catch {
      continue;
    }
    const key = pageKey(link.url);
    // Query strings are usually filters, sorting or tracking: the same page again.
    if (seen.has(key) || parsed.search || SKIP_PATH.test(parsed.pathname)) continue;
    seen.add(key);
    const depth = pathDepth(parsed);
    const match = classify(link);
    if (match) {
      scored.push({ url: link.url, kind: match.kind, rank: match.rank, score: depth * 2 + (match.byPath ? 0 : 1), order });
    } else if (depth === 1) {
      scored.push({ url: link.url, kind: "page", rank: PAGE_KINDS.length, score: 0, order });
    }
  }

  const byQuality = (a: (typeof scored)[number], b: (typeof scored)[number]) => a.score - b.score || a.order - b.order;
  const chosen: typeof scored = [];
  for (const [rank] of PAGE_KINDS.entries()) {
    const best = scored.filter((entry) => entry.rank === rank).sort(byQuality)[0];
    if (best) chosen.push(best);
  }
  const rest = scored.filter((entry) => !chosen.includes(entry)).sort((a, b) => a.rank - b.rank || byQuality(a, b));
  return [...chosen, ...rest].slice(0, Math.max(0, limit)).map(({ url, kind }) => ({ url, kind }));
}

// ───────────────────────────── Fetching ─────────────────────────────

class Budget {
  private readonly endsAt: number;
  private lastRequestAt = 0;

  constructor(totalMs: number) {
    this.endsAt = Date.now() + totalMs;
  }

  left(): number {
    return this.endsAt - Date.now();
  }

  /** Waits out the politeness gap, then returns the time a request may take, or null when the budget is spent. */
  async next(cap: number): Promise<number | null> {
    const wait = this.lastRequestAt + POLITE_DELAY_MS - Date.now();
    if (wait > 0) await sleep(wait);
    const left = this.left();
    if (left < MIN_REQUEST_BUDGET_MS) return null;
    this.lastRequestAt = Date.now();
    return Math.min(cap, left);
  }
}

function charsetOf(contentType: string, body: Buffer): string {
  const fromHeader = contentType.match(/charset=["']?([\w-]+)/i)?.[1];
  if (fromHeader) return fromHeader.toLowerCase();
  const head = body.subarray(0, 2048).toString("latin1");
  return (head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] ?? "utf-8").toLowerCase();
}

function decodeHtml(response: SafeFetchResult): string {
  try {
    return new TextDecoder(charsetOf(response.contentType, response.body)).decode(response.body);
  } catch {
    // Unknown label: UTF-8 with replacement characters is still readable.
    return response.body.toString("utf8");
  }
}

function looksLikeHtml(response: SafeFetchResult): boolean {
  if (/html|xml/.test(response.contentType)) return true;
  if (response.contentType && !response.contentType.startsWith("text/plain")) return false;
  return /<(!doctype html|html|head|body)\b/i.test(response.body.subarray(0, 4096).toString("latin1"));
}

/** Words for the contractor. Anything that is not a ScrapeError is a bug, whose message is for the log only. */
function describeFailure(err: unknown): string {
  if (err instanceof ScrapeError) return err.reason;
  log.warn("unexpected scan failure", { error: errorMessage(err) });
  return "The page could not be read";
}

function pathLabel(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}` || "/";
}

/** Candidate addresses for what the contractor typed, most likely first. */
function homeCandidates(input: string): string[] {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 2000) throw new ScrapeError("invalid_url", "Enter your website address");
  const explicitScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  if (!explicitScheme && /^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[^:]+:\d+(\/|$)/.test(trimmed)) {
    throw new ScrapeError("invalid_url", "Only http and https addresses can be read");
  }
  let url: URL;
  try {
    url = new URL(explicitScheme ? trimmed : `https://${trimmed}`);
  } catch {
    throw new ScrapeError("invalid_url", "That does not look like a web address");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ScrapeError("invalid_url", "Only http and https addresses can be read");
  if (!url.hostname.includes(".") && !url.hostname.startsWith("[")) throw new ScrapeError("invalid_url", "That does not look like a web address");
  url.hash = "";
  if (explicitScheme) return [url.href];
  // Typed without a scheme: plain-http sites still exist among small businesses.
  const insecure = new URL(url.href);
  insecure.protocol = "http:";
  return [url.href, insecure.href];
}

// ───────────────────────────── Images ─────────────────────────────

const IMAGE_ACCEPT = "image/avif,image/webp,image/png,image/jpeg,image/svg+xml,image/*;q=0.8";
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_INPUT_PIXELS = 50_000_000;
/** Long edge an SVG logo is rendered at: plenty for ads, small enough to keep files light. */
const SVG_RENDER_EDGE = 1024;
const RASTER_MIME: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", tiff: "image/tiff" };

export interface DownloadedImage {
  data: Buffer;
  mime: string;
  width: number;
  height: number;
}

/**
 * Downloads an image and proves it is one by decoding it. SVGs are rendered to PNG here, so no
 * markup from another site is ever stored or served. Null for anything that is not a usable image.
 */
export async function downloadImage(url: string, opts: { allowPrivate?: boolean; timeoutMs?: number } = {}): Promise<DownloadedImage | null> {
  let response: SafeFetchResult;
  try {
    response = await safeFetch(url, { maxBytes: MAX_IMAGE_BYTES, timeoutMs: opts.timeoutMs ?? PAGE_TIMEOUT_MS, accept: IMAGE_ACCEPT, allowPrivate: opts.allowPrivate });
  } catch (err) {
    log.debug("image download failed", { error: describeFailure(err) });
    return null;
  }
  if (response.body.length === 0) return null;
  try {
    const meta = await sharp(response.body, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    if (meta.format === "svg") {
      const longEdge = Math.max(meta.width, meta.height, 1);
      const density = Math.min(2400, Math.max(1, (72 * SVG_RENDER_EDGE) / longEdge));
      const png = await sharp(response.body, { density, failOn: "error", limitInputPixels: MAX_INPUT_PIXELS })
        .resize({ width: SVG_RENDER_EDGE, height: SVG_RENDER_EDGE, fit: "inside" })
        .png()
        .toBuffer({ resolveWithObject: true });
      return { data: png.data, mime: "image/png", width: png.info.width, height: png.info.height };
    }
    const mime = meta.format === "heif" ? (meta.compression === "av1" ? "image/avif" : "image/heic") : RASTER_MIME[meta.format];
    if (!mime) return null;
    // A header alone proves little: decode the pixels so truncated or corrupt files are rejected here.
    await sharp(response.body, { failOn: "error", limitInputPixels: MAX_INPUT_PIXELS }).resize(32, 32, { fit: "inside" }).raw().toBuffer();
    const width = meta.autoOrient.width;
    const height = meta.pageHeight && meta.pages && meta.pages > 1 ? meta.pageHeight : meta.autoOrient.height;
    if (!width || !height) return null;
    return { data: response.body, mime, width, height };
  } catch {
    return null;
  }
}

// ───────────────────────────── Snapshot ─────────────────────────────

interface ReadPage {
  url: string;
  kind: string;
  extract: PageExtract;
  colors: ColorCandidate[];
}

const LOGO_SOURCE_RANK: Record<LogoCandidate["source"], number> = { jsonld: 0, "header-logo": 1, "apple-touch-icon": 2, icon: 3, "og-image": 4 };
/** Pages whose photos are most likely finished work come first. */
const IMAGE_PAGE_RANK: Record<string, number> = { gallery: 0, home: 1, services: 2, reviews: 3, "service-area": 3, about: 4, page: 4, contact: 5 };

function pushUnique(list: string[], value: string | null | undefined, limit: number): void {
  if (!value || list.length >= limit) return;
  if (!list.some((known) => known.toLowerCase() === value.toLowerCase())) list.push(value);
}

const TITLE_SEPARATOR = /\s+[|–—·•:-]\s+|\s+[|–—·•]|[|–—·•]\s+/;

/**
 * The business name: structured data, then the declared site name, then the part of the page
 * titles every page shares ("Roof Repair | Summit Roofing" and "About | Summit Roofing").
 */
function siteNameOf(pages: ReadPage[]): string | null {
  for (const page of pages) {
    const named = page.extract.structured.businesses.find((business) => business.name);
    if (named?.name) return named.name;
  }
  const home = pages[0]!.extract.meta;
  if (home.siteName) return home.siteName;
  const segments = pages.map((page) => [...new Set(page.extract.meta.title.split(TITLE_SEPARATOR).map((part) => part.trim()).filter(Boolean))]);
  if (pages.length > 1) {
    const counts = new Map<string, number>();
    for (const parts of segments) for (const part of parts) counts.set(part, (counts.get(part) ?? 0) + 1);
    const shared = [...counts].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1])[0];
    if (shared) return shared[0];
  }
  return segments[0]?.[0] ?? null;
}

function toSnapshot(url: string, pages: ReadPage[], colors: { primary: string; accent: string } | null, warnings: string[]): SiteSnapshot {
  const businesses = pages.flatMap((page) => page.extract.structured.businesses);

  const phones: string[] = [];
  for (const business of businesses) pushUnique(phones, business.telephone ? normalizePhone(business.telephone) : null, 10);
  for (const page of pages) for (const phone of page.extract.phones) pushUnique(phones, phone, 10);

  const emails: string[] = [];
  for (const business of businesses) pushUnique(emails, business.email ? normalizeEmail(business.email) : null, 10);
  for (const page of pages) for (const email of page.extract.emails) pushUnique(emails, email, 10);

  const addresses: string[] = [];
  for (const business of businesses) pushUnique(addresses, business.address, 5);
  for (const page of pages) for (const address of page.extract.addresses) pushUnique(addresses, address, 5);

  const socialLinks: Record<string, string> = {};
  const socialSources = [...businesses.flatMap((business) => business.sameAs.map((link) => classifySocialUrl(link))), ...pages.flatMap((page) => Object.entries(page.extract.socialLinks).map(([key, link]) => ({ key, url: link })))];
  for (const social of socialSources) if (social && !(social.key in socialLinks)) socialLinks[social.key] = social.url;

  const logoCandidates = pages
    .flatMap((page) => page.extract.logoCandidates)
    .filter((candidate, index, all) => all.findIndex((other) => other.url === candidate.url) === index)
    .sort((a, b) => LOGO_SOURCE_RANK[a.source] - LOGO_SOURCE_RANK[b.source])
    .slice(0, 8);

  const images: SiteSnapshot["images"] = [];
  const imageSeen = new Set<string>();
  const pagesForImages = [...pages].sort((a, b) => (IMAGE_PAGE_RANK[a.kind] ?? 4) - (IMAGE_PAGE_RANK[b.kind] ?? 4));
  for (const page of pagesForImages) {
    for (const image of page.extract.images) {
      if (imageSeen.has(image.url) || images.length >= 60) continue;
      imageSeen.add(image.url);
      images.push({ url: image.url, alt: image.alt, page: page.url });
    }
  }

  const reviews: Review[] = [];
  const reviewSeen = new Set<string>();
  for (const page of pages) {
    for (const review of [...page.extract.structured.reviews, ...page.extract.testimonials]) {
      const key = review.text.toLowerCase().slice(0, 100);
      if (reviewSeen.has(key) || reviews.length >= 30) continue;
      reviewSeen.add(key);
      reviews.push({ author: review.author, text: review.text, rating: review.rating, source: "website" });
    }
  }

  const rated = pages.find((page) => page.extract.structured.rating)?.extract.structured.rating;

  const structured: Record<string, unknown>[] = [];
  const structuredSeen = new Set<string>();
  for (const raw of pages.flatMap((page) => page.extract.structured.raw)) {
    const key = JSON.stringify(raw);
    if (structuredSeen.has(key) || structured.length >= 5) continue;
    structuredSeen.add(key);
    structured.push(raw);
  }

  const home = pages[0]!.extract.meta;
  const description = businesses.find((business) => business.description)?.description ?? home.description ?? home.og.description ?? null;

  return {
    url,
    pages: pages.map((page) => ({ url: page.url, kind: page.kind, title: page.extract.meta.title, text: page.extract.text })),
    siteName: siteNameOf(pages),
    description,
    phones,
    emails,
    addresses,
    socialLinks,
    logoCandidates,
    images,
    colors,
    reviews,
    rating: rated ? { value: rated.value, count: rated.count, source: "website" } : null,
    structured,
    warnings,
  };
}

/**
 * Reads the contractor's website: the home page, then up to `maxPages - 1` of its most useful
 * pages, its main stylesheets and its logo. Throws {@link ScrapeError} only when the home page
 * cannot be read; anything later that fails becomes a warning.
 */
export async function scanWebsite(inputUrl: string, opts: ScanOptions = {}): Promise<SiteSnapshot> {
  const maxPages = Math.min(MAX_PAGES_CEILING, Math.max(1, Math.floor(opts.maxPages ?? DEFAULT_MAX_PAGES)));
  const allowPrivate = opts.allowPrivate;
  const budget = new Budget(Math.min(TOTAL_BUDGET_MS, Math.max(0, opts.budgetMs ?? TOTAL_BUDGET_MS)));
  const warnings: string[] = [];

  // Home page. Redirects (to https, to "www.", to a new domain) are followed by safeFetch.
  let homeResponse: SafeFetchResult | null = null;
  let homeError: unknown = null;
  for (const candidate of homeCandidates(inputUrl)) {
    const timeoutMs = await budget.next(PAGE_TIMEOUT_MS);
    if (timeoutMs === null) break;
    try {
      homeResponse = await safeFetch(candidate, { timeoutMs, accept: HTML_ACCEPT, allowPrivate });
      break;
    } catch (err) {
      homeError = err;
      // Only a connection problem can be cured by plain http; a refusal or an error page cannot.
      if (!(err instanceof ScrapeError) || (err.code !== "network" && err.code !== "timeout")) break;
    }
  }
  if (!homeResponse) throw homeError instanceof ScrapeError ? homeError : new ScrapeError("network", "The website could not be reached");
  if (!looksLikeHtml(homeResponse)) throw new ScrapeError("http_error", "That address does not lead to a web page");

  const homeUrl = homeResponse.finalUrl;
  const site = siteKey(homeUrl);
  const home$ = loadHtml(decodeHtml(homeResponse));
  const homeExtract = extractPage(home$, homeUrl);
  const pages: ReadPage[] = [{ url: homeUrl, kind: "home", extract: homeExtract, colors: colorsFromHtml(home$) }];

  // robots.txt is read after the home page: the contractor asked for that page by typing it, like a visitor would.
  let robots: RobotsRules = allowEverything;
  const robotsTimeout = maxPages > 1 ? await budget.next(5_000) : null;
  if (robotsTimeout !== null) {
    try {
      const response = await safeFetch(new URL("/robots.txt", homeUrl).href, { timeoutMs: robotsTimeout, maxBytes: 512 * 1024, accept: "text/plain,*/*;q=0.5", allowPrivate });
      if (!/html/.test(response.contentType)) robots = parseRobots(response.body.toString("utf8"));
    } catch {
      // No robots.txt (usually a 404) means no restrictions.
    }
  }
  const allowed = (url: string) => {
    const parsed = new URL(url);
    return siteKey(url) !== site || robots.isAllowed(`${parsed.pathname}${parsed.search}`);
  };

  // Disallowed pages are removed before the cap so they do not take the place of readable ones.
  const planned = planPages(homeExtract.links.filter((link) => allowed(link.url)), homeUrl, maxPages - 1);
  const skippedByRobots = planPages(homeExtract.links, homeUrl, Number.POSITIVE_INFINITY).filter((page) => !allowed(page.url)).length;
  for (const page of planned) {
    const timeoutMs = await budget.next(PAGE_TIMEOUT_MS);
    if (timeoutMs === null) {
      warnings.push("Stopped early: the website was slow, so only some pages were read");
      break;
    }
    try {
      const response = await safeFetch(page.url, { timeoutMs, accept: HTML_ACCEPT, allowPrivate });
      // A page that redirects off the site (a booking widget, a franchise portal) is not the contractor's own content.
      if (siteKey(response.finalUrl) !== site || !looksLikeHtml(response)) continue;
      if (pages.some((known) => pageKey(known.url) === pageKey(response.finalUrl))) continue;
      const $ = loadHtml(decodeHtml(response));
      pages.push({ url: response.finalUrl, kind: page.kind, extract: extractPage($, response.finalUrl), colors: colorsFromHtml($) });
    } catch (err) {
      warnings.push(`Could not read ${pathLabel(page.url)}: ${describeFailure(err)}`);
    }
  }
  if (skippedByRobots > 0) warnings.push(`Skipped ${skippedByRobots} page${skippedByRobots === 1 ? "" : "s"} the website asks automated visitors not to read`);

  const colorCandidates = pages.flatMap((page) => page.colors);
  for (const sheet of brandStylesheetUrls(home$, homeUrl, MAX_STYLESHEETS).filter(allowed)) {
    const timeoutMs = await budget.next(8_000);
    if (timeoutMs === null) break;
    try {
      const response = await safeFetch(sheet, { timeoutMs, maxBytes: 1024 * 1024, accept: "text/css,*/*;q=0.1", allowPrivate });
      colorCandidates.push(...colorsFromCss(response.body.toString("utf8")));
    } catch (err) {
      log.debug("stylesheet skipped", { error: describeFailure(err) });
    }
  }

  const snapshot = toSnapshot(homeUrl, pages, null, warnings);

  // The share image is usually a photo, whose colours say nothing about the brand.
  for (const logo of snapshot.logoCandidates.filter((candidate) => candidate.source !== "og-image" && allowed(candidate.url)).slice(0, 2)) {
    const timeoutMs = await budget.next(8_000);
    if (timeoutMs === null) break;
    const image = await downloadImage(logo.url, { allowPrivate, timeoutMs });
    if (!image) continue;
    colorCandidates.push(...(await colorsFromImage(image.data)));
    break;
  }
  snapshot.colors = pickBrandColors(colorCandidates);
  if (!snapshot.colors) warnings.push("No brand colours found on the website");

  log.info("website scanned", { pages: snapshot.pages.length, warnings: warnings.length });
  return snapshot;
}

// ───────────────────────────── Prompt digest ─────────────────────────────

/** Page text is wrapped in triple quotes by the caller; the site must not be able to close them. */
function neutralise(text: string): string {
  return text.replace(/"{3,}/g, '"').replace(/`{3,}/g, "`");
}

function structuredFacts(objects: Record<string, unknown>[]): string[] {
  const lines: string[] = [];
  for (const object of objects) {
    const compact = JSON.stringify(object, (key, value: unknown) => (key === "review" || key === "image" || key === "@context" ? undefined : value));
    if (compact && compact !== "{}") lines.push(compact.slice(0, 2000));
  }
  return lines;
}

/** Shares `total` characters between texts so short pages are kept whole and long ones split what remains equally. */
function fairShares(lengths: number[], total: number): number[] {
  const shares = lengths.map(() => 0);
  let remaining = Math.max(0, total);
  let open = lengths.map((_, index) => index);
  while (open.length > 0 && remaining > 0) {
    const each = Math.floor(remaining / open.length);
    if (each === 0) break;
    const next: number[] = [];
    for (const index of open) {
      const grant = Math.min(each, lengths[index]! - shares[index]!);
      shares[index]! += grant;
      remaining -= grant;
      if (shares[index]! < lengths[index]!) next.push(index);
    }
    if (next.length === open.length) break;
    open = next;
  }
  return shares;
}

function cut(text: string, length: number): string {
  if (text.length <= length) return text;
  const slice = text.slice(0, length);
  const boundary = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(". "), slice.lastIndexOf(" "));
  return `${(boundary > length * 0.7 ? slice.slice(0, boundary + 1) : slice).trimEnd()} …`;
}

/** A compact text digest of the snapshot for a language model: facts first, then page texts shared out fairly. */
export function snapshotForPrompt(s: SiteSnapshot, maxChars = 24000): string {
  const facts: string[] = [`Website: ${s.url}`];
  if (s.siteName) facts.push(`Site name: ${s.siteName}`);
  if (s.description) facts.push(`Description: ${s.description}`);
  if (s.phones.length) facts.push(`Phone numbers: ${s.phones.join(", ")}`);
  if (s.emails.length) facts.push(`Email addresses: ${s.emails.join(", ")}`);
  if (s.addresses.length) facts.push(`Postal addresses: ${s.addresses.join(" | ")}`);
  const socials = Object.entries(s.socialLinks);
  if (socials.length) facts.push(`Social profiles: ${socials.map(([key, url]) => `${key} ${url}`).join(", ")}`);
  if (s.rating) facts.push(`Rating stated on the site: ${s.rating.value} out of 5 from ${s.rating.count} reviews`);
  if (s.reviews.length) facts.push(`Customer reviews quoted on the site: ${s.reviews.length}`);
  const structured = structuredFacts(s.structured);
  if (structured.length) facts.push("Structured data published by the site:", ...structured);

  const header = neutralise(facts.join("\n")).slice(0, Math.floor(maxChars * 0.4));
  const pages = s.pages.map((page) => ({ heading: neutralise(`\n\n## Page: ${page.title || pathLabel(page.url)} (${page.kind}, ${page.url})\n`), text: neutralise(page.text) }));
  const fixed = header.length + pages.reduce((sum, page) => sum + page.heading.length, 0);
  const shares = fairShares(
    pages.map((page) => page.text.length),
    maxChars - fixed - pages.length * 2,
  );
  const body = pages.map((page, index) => (shares[index]! > 0 ? `${page.heading}${cut(page.text, shares[index]!)}` : "")).join("");
  return `${header}${body}`.slice(0, maxChars);
}
