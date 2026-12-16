import "server-only";
import { load, type CheerioAPI } from "cheerio";
import type { AnyNode, Element } from "domhandler";

/**
 * Pure extraction of facts from one HTML page. Nothing here touches the network,
 * and nothing is inferred: every value returned is present in the markup.
 * The input is untrusted, so all strings are stripped of markup and capped.
 */

// ───────────────────────────── Types ─────────────────────────────

export interface PageMeta {
  title: string;
  description: string | null;
  canonical: string | null;
  /** Open Graph tags without the "og:" prefix, e.g. `image`, `site_name`. */
  og: Record<string, string>;
  themeColor: string | null;
  siteName: string | null;
}

export interface ExtractedReview {
  author: string;
  text: string;
  /** 1 to 5, or 0 when the page shows no rating for this review. */
  rating: number;
}

export interface StructuredBusiness {
  types: string[];
  name: string | null;
  description: string | null;
  url: string | null;
  telephone: string | null;
  email: string | null;
  logo: string | null;
  image: string | null;
  address: string | null;
  areaServed: string[];
  openingHours: string[];
  sameAs: string[];
}

export interface StructuredData {
  businesses: StructuredBusiness[];
  rating: { value: number; count: number } | null;
  reviews: ExtractedReview[];
  /** The business objects as published, sanitised and size-capped. */
  raw: Record<string, unknown>[];
}

export interface LogoCandidate {
  url: string;
  source: "jsonld" | "header-logo" | "apple-touch-icon" | "icon" | "og-image";
}

export interface ImageCandidate {
  url: string;
  alt: string;
  /** Declared pixel size, 0 when the markup does not say. */
  width: number;
  height: number;
}

export interface PageLink {
  url: string;
  /** Every distinct anchor label pointing at the URL, joined with " / ". */
  text: string;
}

export interface PageExtract {
  url: string;
  meta: PageMeta;
  structured: StructuredData;
  text: string;
  headings: string[];
  phones: string[];
  emails: string[];
  addresses: string[];
  socialLinks: Record<string, string>;
  logoCandidates: LogoCandidate[];
  images: ImageCandidate[];
  links: PageLink[];
  testimonials: ExtractedReview[];
}

// ───────────────────────────── String hygiene ─────────────────────────────

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…" };

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, body: string) => {
    if (body[0] !== "#") return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
    const code = body[1]!.toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Turns a string from structured data into plain text: executable blocks are dropped
 * with their content, remaining tags are removed, entities decoded, whitespace collapsed.
 */
export function plainText(value: unknown, maxLength = 500): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  // Decoded twice at most by design: once here, so "&lt;script&gt;" is also seen as a tag and removed.
  const decoded = decodeEntities(String(value).slice(0, maxLength * 8));
  const stripped = decoded
    // Tag bodies stop at the next "<" as well as ">": with "[^>]*" an unclosed "<a <a <a ..." makes every match scan to the end (quadratic).
    .replace(/<(script|style)\b[^<>]*>[\s\S]*?(<\/\1\s*>|$)/gi, " ")
    .replace(/<\/?[a-z!][^<>]*>/gi, " ")
    // Control characters are exactly what must go.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  return collapse(stripped).slice(0, maxLength);
}

/** Resolves a link against the page and keeps only http(s) targets without credentials. */
export function resolveUrl(href: string | undefined | null, base: string): string | null {
  const raw = (href ?? "").trim();
  if (!raw || raw.length > 2000) return null;
  try {
    const url = new URL(raw, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // "https://example.com@10.0.0.1/" reads as example.com to a person; safeFetch refuses it anyway.
    if (url.username || url.password) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

/** Real pages nest well under 100 elements deep; this only ever trims hostile or broken markup. */
const MAX_NESTING = 400;
const VOID_ELEMENTS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "keygen", "link", "meta", "param", "source", "track", "wbr"]);
/** Elements the parser closes on its own; counting them would inflate the depth of ordinary lists and tables. */
const IMPLIED_END = new Set(["p", "li", "dt", "dd", "tr", "td", "th", "tbody", "thead", "tfoot", "option", "optgroup", "colgroup", "caption", "rb", "rt", "rp"]);
/**
 * Tag bodies are `[^<>]*`, not `[^>]*`: on a page of unclosed "<a <a <a ..." the latter makes every
 * match attempt scan to the end of the document, which took minutes on 1 MB. A tag with a literal
 * "<" inside an attribute is then simply not counted, which only matters for the depth estimate.
 */
const MARKUP_TOKEN = /<!--[^]*?(?:-->|$)|<(script|style|textarea|title|xmp|iframe|noembed|noframes)\b[^<>]*>[^]*?(?:<\/\1\s*>|$)|<(\/?)([a-z][a-z0-9:-]*)\b[^<>]*>/gi;

/**
 * Drops opening tags (and their matching closers) beyond {@link MAX_NESTING} levels before the
 * page is parsed. The HTML parser and every descendant selector cost time proportional to
 * depth, so 3 MB of unclosed `<div>`s would otherwise stall the process for minutes. Text is kept.
 */
function capNesting(html: string): string {
  let depth = 0;
  const dropped = new Map<string, number>();
  return html.replace(MARKUP_TOKEN, (token: string, rawText: string | undefined, slash: string | undefined, rawName: string | undefined) => {
    if (rawText !== undefined || rawName === undefined) return token;
    const name = rawName.toLowerCase();
    if (VOID_ELEMENTS.has(name) || IMPLIED_END.has(name) || token.endsWith("/>")) return token;
    if (slash) {
      const owed = dropped.get(name) ?? 0;
      if (owed > 0) {
        dropped.set(name, owed - 1);
        return "";
      }
      depth = Math.max(0, depth - 1);
      return token;
    }
    if (depth >= MAX_NESTING) {
      dropped.set(name, (dropped.get(name) ?? 0) + 1);
      return " ";
    }
    depth++;
    return token;
  });
}

export function loadHtml(html: string): CheerioAPI {
  return load(capNesting(html));
}

/** The URL relative links resolve against: `<base href>` when the page declares one. */
export function baseUrl($: CheerioAPI, pageUrl: string): string {
  return resolveUrl($("base[href]").first().attr("href"), pageUrl) ?? pageUrl;
}

// ───────────────────────────── Meta ─────────────────────────────

export function extractMeta($: CheerioAPI, pageUrl: string): PageMeta {
  const base = baseUrl($, pageUrl);
  const content = (selector: string) => plainText($(selector).first().attr("content"), 1000) || null;
  const og: Record<string, string> = {};
  $('meta[property^="og:"], meta[name^="og:"]').each((_, el) => {
    const key = ($(el).attr("property") ?? $(el).attr("name") ?? "").slice(3).toLowerCase();
    const value = plainText($(el).attr("content"), 1000);
    if (key && value && !(key in og) && Object.keys(og).length < 40) og[key] = value;
  });
  return {
    title: plainText($("head title").first().text() || $("title").first().text(), 300),
    description: content('meta[name="description" i]'),
    canonical: resolveUrl($('link[rel="canonical" i]').first().attr("href"), base),
    og,
    themeColor: content('meta[name="theme-color" i]') ?? content('meta[name="msapplication-TileColor" i]'),
    siteName: og.site_name ?? content('meta[name="application-name" i]'),
  };
}

// ───────────────────────────── JSON-LD ─────────────────────────────

type Json = Record<string, unknown>;

const MAX_JSONLD_BYTES = 300_000;
const MAX_JSONLD_NODES = 2000;
const MAX_JSONLD_DEPTH = 10;

const BUSINESS_TYPES = new Set([
  "organization", "corporation", "localbusiness", "homeandconstructionbusiness", "plumber", "electrician", "roofingcontractor",
  "hvacbusiness", "generalcontractor", "housepainter", "locksmith", "movingcompany", "professionalservice", "autorepair",
  "store", "onlinebusiness", "landscapingbusiness", "pestcontrol", "cleaningservice", "emergencyservice", "financialservice",
]);

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function typesOf(node: Json): string[] {
  return asArray(node["@type"])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.replace(/^https?:\/\/schema\.org\//i, "").replace(/^schema:/i, "").trim())
    .filter(Boolean);
}

function hasType(node: Json, name: string): boolean {
  return typesOf(node).some((t) => t.toLowerCase() === name);
}

function isBusinessNode(node: Json): boolean {
  // A bare "Service" (or "RoofingService") is something the business offers, not the business itself.
  return typesOf(node).some((t) => BUSINESS_TYPES.has(t.toLowerCase()) || /.(Business|Contractor)$/.test(t));
}

/** Parses every JSON-LD block that is valid JSON; anything else is ignored rather than repaired. */
function parseJsonLdBlocks($: CheerioAPI): unknown[] {
  const blocks: unknown[] = [];
  $('script[type="application/ld+json" i]').each((_, el) => {
    const source = $(el).text();
    if (!source.trim() || source.length > MAX_JSONLD_BYTES) return;
    // Some CMS plugins wrap the JSON in an HTML comment or CDATA section.
    const cleaned = source.replace(/^\s*(?:<!--|\/\/\s*<!\[CDATA\[|<!\[CDATA\[)/, "").replace(/(?:-->|\/\/\s*\]\]>|\]\]>)\s*$/, "");
    try {
      blocks.push(JSON.parse(cleaned));
    } catch {
      // Not JSON: skip the block.
    }
  });
  return blocks;
}

/** Every typed object in the documents, however deeply nested (`@graph`, `review`, `address`, ...). */
function collectNodes(blocks: unknown[]): Json[] {
  const nodes: Json[] = [];
  const queue: { value: unknown; depth: number }[] = blocks.map((value) => ({ value, depth: 0 }));
  let visited = 0;
  while (queue.length > 0 && visited < MAX_JSONLD_NODES) {
    const { value, depth } = queue.shift()!;
    visited++;
    if (depth > MAX_JSONLD_DEPTH) continue;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 200)) queue.push({ value: item, depth: depth + 1 });
    } else if (isObject(value)) {
      if (typesOf(value).length > 0) nodes.push(value);
      for (const child of Object.values(value)) {
        if (typeof child === "object" && child !== null) queue.push({ value: child, depth: depth + 1 });
      }
    }
  }
  return nodes;
}

function textField(node: Json, key: string, maxLength = 500): string | null {
  const value = node[key];
  const first = Array.isArray(value) ? value[0] : value;
  if (isObject(first)) return plainText(first.name ?? first["@value"], maxLength) || null;
  return plainText(first, maxLength) || null;
}

function urlField(node: Json, key: string, base: string): string | null {
  const first = asArray(node[key])[0];
  const raw = isObject(first) ? (first.url ?? first.contentUrl ?? first["@id"]) : first;
  return typeof raw === "string" ? resolveUrl(raw, base) : null;
}

function formatAddress(value: unknown): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first === "string") return plainText(first, 200) || null;
  if (!isObject(first)) return null;
  const street = plainText(first.streetAddress, 120);
  const city = plainText(first.addressLocality, 80);
  const region = plainText(isObject(first.addressRegion) ? first.addressRegion.name : first.addressRegion, 40);
  const zip = plainText(first.postalCode, 12);
  const tail = [city, [region, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [street, tail].filter(Boolean).join(", ") || null;
}

function nameList(value: unknown, limit: number): string[] {
  const names = asArray(value)
    .map((item) => (isObject(item) ? plainText(item.name, 80) : plainText(item, 80)))
    .filter(Boolean);
  return [...new Set(names)].slice(0, limit);
}

function dayName(value: unknown): string {
  return plainText(value, 40).replace(/^https?:\/\/schema\.org\//i, "");
}

function openingHours(node: Json): string[] {
  const lines = asArray(node.openingHours).map((line) => plainText(line, 80)).filter(Boolean);
  for (const spec of asArray(node.openingHoursSpecification)) {
    if (!isObject(spec)) continue;
    const days = asArray(spec.dayOfWeek).map(dayName).filter(Boolean).join(", ");
    const opens = plainText(spec.opens, 10);
    const closes = plainText(spec.closes, 10);
    if (days && opens && closes) lines.push(`${days} ${opens}-${closes}`);
  }
  return [...new Set(lines)].slice(0, 14);
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const parsed = Number(value.trim().replace(",", "."));
  return value.trim() && Number.isFinite(parsed) ? parsed : null;
}

/**
 * Ratings are only accepted on the 1-5 scale they will be displayed on. A "9.2 out of 10"
 * is skipped instead of rescaled, because a converted number is not what the site states.
 */
function fiveStarValue(rating: Json): number | null {
  const value = toNumber(rating.ratingValue);
  const best = rating.bestRating === undefined ? 5 : toNumber(rating.bestRating);
  if (value === null || best !== 5 || value < 1 || value > 5) return null;
  return value;
}

function aggregateRating(value: unknown): { value: number; count: number } | null {
  const node = asArray(value)[0];
  if (!isObject(node)) return null;
  const stars = fiveStarValue(node);
  const count = toNumber(node.reviewCount) ?? toNumber(node.ratingCount);
  if (stars === null || count === null || count < 1) return null;
  return { value: Math.round(stars * 10) / 10, count: Math.floor(count) };
}

const MIN_REVIEW_CHARS = 20;
const MAX_REVIEW_CHARS = 1500;

function cleanAuthor(value: string): string {
  return collapse(value.replace(/^[\s\-–—~,|·•]+/, "")).slice(0, 80);
}

/** Quotation marks around a testimonial are decoration, not part of what the customer said. */
function cleanQuote(value: string): string {
  return collapse(value).replace(/^["“”«']+\s*/, "").replace(/\s*["“”»']+$/, "");
}

function reviewFromNode(node: Json): ExtractedReview | null {
  const authorNode = asArray(node.author)[0];
  const author = cleanAuthor(plainText(isObject(authorNode) ? authorNode.name : authorNode, 120));
  // Reviews longer than the cap are skipped, never cut: a shortened quote is no longer verbatim.
  const text = cleanQuote(plainText(node.reviewBody ?? node.description, MAX_REVIEW_CHARS + 1));
  if (!author || text.length < MIN_REVIEW_CHARS || text.length > MAX_REVIEW_CHARS) return null;
  const ratingNode = asArray(node.reviewRating)[0];
  const rating = isObject(ratingNode) ? fiveStarValue(ratingNode) : null;
  return { author, text, rating: rating ?? 0 };
}

function dedupeReviews(reviews: ExtractedReview[]): ExtractedReview[] {
  const seen = new Set<string>();
  return reviews.filter((review) => {
    const key = review.text.toLowerCase().slice(0, 100);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Deep copy with markup removed and every dimension bounded, so hostile JSON-LD cannot bloat stored snapshots. */
function sanitizeJson(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return plainText(value, 1000);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 6 || value === null || typeof value !== "object") return null;
  if (Array.isArray(value)) return value.slice(0, 40).map((item) => sanitizeJson(item, depth + 1));
  const out: Json = {};
  for (const [rawKey, child] of Object.entries(value).slice(0, 60)) {
    const key = plainText(rawKey, 80);
    // JSON.parse keeps "__proto__" as an ordinary key; assigning it here would replace the copy's prototype instead.
    if (!key || UNSAFE_KEYS.has(key)) continue;
    out[key] = sanitizeJson(child, depth + 1);
  }
  return out;
}

function businessFromNode(node: Json, base: string): StructuredBusiness {
  return {
    types: typesOf(node).map((t) => plainText(t, 60)).filter(Boolean),
    name: textField(node, "name", 120),
    description: textField(node, "description", 1000),
    url: urlField(node, "url", base),
    telephone: textField(node, "telephone", 40),
    email: textField(node, "email", 120)?.replace(/^mailto:/i, "") ?? null,
    logo: urlField(node, "logo", base),
    image: urlField(node, "image", base),
    address: formatAddress(node.address),
    areaServed: nameList(node.areaServed, 30),
    openingHours: openingHours(node),
    sameAs: asArray(node.sameAs)
      .map((link) => (typeof link === "string" ? resolveUrl(link, base) : null))
      .filter((link): link is string => link !== null)
      .slice(0, 20),
  };
}

export function extractStructuredData($: CheerioAPI, pageUrl: string): StructuredData {
  const base = baseUrl($, pageUrl);
  const nodes = collectNodes(parseJsonLdBlocks($));
  const businessNodes = nodes.filter(isBusinessNode).slice(0, 5);
  // LocalBusiness and its subtypes describe the contractor better than a bare Organization.
  businessNodes.sort((a, b) => Number(hasType(a, "organization")) - Number(hasType(b, "organization")));

  const ratingOwner = businessNodes.find((node) => node.aggregateRating !== undefined);
  const looseRating = nodes.find((node) => hasType(node, "aggregaterating"));
  const reviews = nodes
    .filter((node) => hasType(node, "review"))
    .map(reviewFromNode)
    .filter((review): review is ExtractedReview => review !== null);

  return {
    businesses: businessNodes.map((node) => businessFromNode(node, base)),
    rating: aggregateRating(ratingOwner?.aggregateRating) ?? aggregateRating(looseRating),
    reviews: dedupeReviews(reviews).slice(0, 30),
    raw: businessNodes.map((node) => sanitizeJson(node)).filter(isObject),
  };
}

// ───────────────────────────── Visible text ─────────────────────────────

const NEVER_TEXT = new Set(["script", "style", "noscript", "template", "svg", "iframe", "object", "embed", "canvas", "select", "option", "head", "title", "meta", "link"]);
const CHROME_TAGS = new Set(["nav", "footer", "form", "button", "dialog"]);
const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "br", "dd", "div", "dl", "dt", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "li", "main", "ol", "p", "pre", "section", "table", "td", "th", "tr", "ul",
]);
const BANNER_HINT = /cookie|consent|gdpr|onetrust|cky-/i;

function isHidden(el: Element): boolean {
  if ("hidden" in el.attribs || el.attribs["aria-hidden"] === "true") return true;
  return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.attribs.style ?? "");
}

/** A `<header>` inside an article or main content is that content's heading; anywhere else it is the site banner and menu. */
function isSiteHeader(el: Element): boolean {
  if (el.name !== "header") return false;
  for (let parent = el.parent; parent && parent.type === "tag"; parent = parent.parent) {
    if (parent.name === "main" || parent.name === "article" || parent.attribs.role === "main") return false;
  }
  return true;
}

function isChrome(el: Element): boolean {
  if (CHROME_TAGS.has(el.name) || isSiteHeader(el)) return true;
  const role = el.attribs.role ?? "";
  if (role === "navigation" || role === "contentinfo" || role === "dialog" || role === "banner") return true;
  return BANNER_HINT.test(`${el.attribs.id ?? ""} ${el.attribs.class ?? ""}`);
}

const UNLIMITED = { maxNodes: Number.POSITIVE_INFINITY, maxChars: Number.POSITIVE_INFINITY };

/**
 * Text of a subtree with line breaks at block boundaries, read up to the given limits;
 * `complete` says whether the whole subtree fit. Iterative on purpose: hostile pages can
 * nest elements deeper than the call stack allows.
 */
function walkText(roots: AnyNode[], skip: (el: Element) => boolean, limits: { maxNodes: number; maxChars: number }): { text: string; complete: boolean } {
  const out: string[] = [];
  const stack: (AnyNode | null)[] = [...roots].reverse();
  const { maxNodes, maxChars } = limits;
  let visited = 0;
  let chars = 0;
  let truncated = false;
  while (stack.length > 0 && visited < maxNodes && !truncated) {
    const node = stack.pop()!;
    visited++;
    if (node === null) {
      out.push("\n");
    } else if (node.type === "text") {
      const room = maxChars - chars;
      if (node.data.length > room) truncated = true;
      const data = truncated ? node.data.slice(0, room) : node.data;
      chars += data.length;
      out.push(data);
    } else if (node.type === "tag") {
      if (NEVER_TEXT.has(node.name) || skip(node)) continue;
      const block = BLOCK_TAGS.has(node.name);
      if (block) {
        out.push("\n");
        stack.push(null);
      }
      // Children past the node budget would never be visited; not stacking them keeps a capped call cheap on a huge flat list.
      const take = Math.min(node.children.length, maxNodes - visited);
      for (let i = take - 1; i >= 0; i--) stack.push(node.children[i]!);
    }
  }
  const text = out
    .join("")
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return { text, complete: stack.length === 0 && !truncated };
}

function renderText(roots: AnyNode[], skip: (el: Element) => boolean, limits = UNLIMITED): string {
  return walkText(roots, skip, limits).text;
}

function capText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength);
  const boundary = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(" "));
  return (boundary > maxLength * 0.8 ? cut.slice(0, boundary) : cut).trimEnd();
}

function bodyNodes($: CheerioAPI): AnyNode[] {
  const body = $("body").first().toArray();
  return body.length > 0 ? body : $.root().toArray();
}

/** Readable page copy without navigation, footers, forms, cookie banners and hidden elements. */
export function extractText($: CheerioAPI, maxLength = 8000): string {
  return capText(renderText(bodyNodes($), (el) => isChrome(el) || isHidden(el)), maxLength);
}

/** Everything a visitor can read, footer included: contact details usually live there. */
function fullText($: CheerioAPI): string {
  return renderText(bodyNodes($), () => false, { maxNodes: Number.POSITIVE_INFINITY, maxChars: 200_000 });
}

/** Headings can nest inside each other on hostile pages: reading each one's whole subtree would be quadratic. */
const HEADING_LIMITS = { maxNodes: 500, maxChars: 1000 };

export function extractHeadings($: CheerioAPI, limit = 40): string[] {
  const headings: string[] = [];
  $("h1, h2, h3").each((_, el) => {
    const text = collapse(renderText([el], isHidden, HEADING_LIMITS)).slice(0, 160);
    if (text && !headings.includes(text) && headings.length < limit) headings.push(text);
  });
  return headings;
}

// ───────────────────────────── Phones and emails ─────────────────────────────

/** Formats a North American number as "(512) 555-0142"; null for anything that is not one. */
export function normalizePhone(raw: string): string | null {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length !== 10) return null;
  // Area and exchange codes never start with 0 or 1; N11 codes are services, not subscribers.
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits) || /^[2-9]11/.test(digits)) return null;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

// A separator or parenthesis is required in running text so order numbers and ids are not read as phones.
const PHONE_IN_TEXT = /(?<![\d.\-/#])(?:\+?1[\s.\-]{1,2})?(?:\(\d{3}\)\s{0,2}|\d{3}[\s.\-]{1,2})\d{3}[\s.\-]{1,2}\d{4}(?![\d\-])/g;

/** US phone numbers, numbers from `tel:` links first, then by order of appearance in the text. */
export function extractPhones($: CheerioAPI): string[] {
  const phones: string[] = [];
  const add = (raw: string) => {
    const phone = normalizePhone(raw);
    if (phone && !phones.includes(phone) && phones.length < 10) phones.push(phone);
  };
  $('a[href^="tel:" i]').each((_, el) => add(decodeURIComponentSafe(($(el).attr("href") ?? "").slice(4)).split(/[;,xX]/)[0] ?? ""));
  for (const match of fullText($).matchAll(PHONE_IN_TEXT)) add(match[0]);
  return phones;
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const EMAIL = /[a-z0-9][a-z0-9._%+\-]{0,63}@[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?(?:\.[a-z0-9\-]{1,63})*\.[a-z]{2,24}/gi;
const FILE_TLDS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "css", "js", "json", "html", "php"]);
const JUNK_EMAIL_DOMAINS = /(^|\.)(example\.(com|org|net)|sentry\.io|sentry-next\.wixpress\.com|wixpress\.com|domain\.com|yourdomain\.com|email\.com|mysite\.com|godaddy\.com|schema\.org|w3\.org)$/;
const JUNK_EMAIL_LOCALS = /^(no-?reply|donotreply|do-not-reply|your-?name|you|name|user|username|email|example|test)$/;

export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase().replace(/^mailto:/, "");
  const match = email.match(EMAIL);
  if (!match || match[0] !== email || email.length > 120) return null;
  const [local, domain] = email.split("@") as [string, string];
  if (FILE_TLDS.has(domain.split(".").pop()!)) return null;
  if (JUNK_EMAIL_DOMAINS.test(domain) || JUNK_EMAIL_LOCALS.test(local)) return null;
  return email;
}

/** Cloudflare replaces addresses with a hex string whose first byte is the XOR key for the rest. */
function decodeCloudflareEmail(hex: string): string {
  if (!/^([0-9a-f]{2}){2,128}$/i.test(hex)) return "";
  const bytes = hex.match(/../g)!.map((pair) => parseInt(pair, 16));
  const key = bytes[0]!;
  return String.fromCharCode(...bytes.slice(1).map((byte) => byte ^ key));
}

/** Email addresses from `mailto:` links first, then obfuscated and plain-text ones. */
export function extractEmails($: CheerioAPI): string[] {
  const emails: string[] = [];
  const add = (raw: string) => {
    const email = normalizeEmail(raw);
    if (email && !emails.includes(email) && emails.length < 10) emails.push(email);
  };
  $('a[href^="mailto:" i]').each((_, el) => {
    const target = decodeURIComponentSafe(($(el).attr("href") ?? "").slice(7)).split("?")[0] ?? "";
    for (const part of target.split(",")) add(part);
  });
  $("[data-cfemail]").each((_, el) => add(decodeCloudflareEmail($(el).attr("data-cfemail") ?? "")));
  for (const match of fullText($).matchAll(EMAIL)) add(match[0]);
  return emails;
}

// ───────────────────────────── Postal addresses ─────────────────────────────

const STREET_SUFFIX =
  "Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Way|Court|Ct|Highway|Hwy|Parkway|Pkwy|Place|Pl|Circle|Cir|Terrace|Ter|Trail|Trl|Loop|Square|Sq|Pike|Route|Rte|Expressway|Expy|Freeway|Fwy|Plaza|Row|Run|Crossing|Xing";
const US_STATE =
  "AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY";
const STREET_ADDRESS = new RegExp(
  String.raw`\b\d{1,6}(?:-\d{1,5})?\s+(?:[A-Za-z0-9.'#-]+\s+){0,5}?(?:${STREET_SUFFIX})\b\.?` +
    String.raw`(?:\s+(?:N|S|E|W|NE|NW|SE|SW)\b\.?)?` +
    String.raw`(?:\s*,?\s*(?:Suite|Ste|Unit|Apt|Bldg|Building|#)\.?\s*[A-Za-z0-9-]{1,8})?` +
    String.raw`\s*,?\s+(?:[A-Za-z.'-]+\s+){0,3}?[A-Za-z.'-]+\s*,?\s+(?:${US_STATE})\b\.?,?\s+\d{5}(?:-\d{4})?\b`,
  "g",
);
const PO_BOX_ADDRESS = new RegExp(
  String.raw`\bP\.?\s?O\.?\s+Box\s+\d{1,6}\s*,?\s+(?:[A-Za-z.'-]+\s+){0,3}?[A-Za-z.'-]+\s*,?\s+(?:${US_STATE})\b\.?,?\s+\d{5}(?:-\d{4})?\b`,
  "gi",
);

/** One spelling per address, so "Dallas, TX, 75150" and "Dallas, TX 75150" are recognised as the same place. */
function tidyAddress(value: string): string {
  return collapse(value)
    .replace(/\s+,/g, ",")
    .replace(/,(\s*,)+/g, ",")
    .replace(/\b([A-Z]{2})\.?,?\s+(\d{5}(?:-\d{4})?)$/, "$1 $2");
}

/** US street and PO box addresses that carry a state and ZIP code; nothing looser is guessed at. */
export function extractAddresses($: CheerioAPI): string[] {
  // Lines become comma breaks: "123 Main St<br>Austin, TX 78701" is one address over two lines.
  const text = fullText($).replace(/\n+/g, ", ");
  const found: string[] = [];
  for (const pattern of [STREET_ADDRESS, PO_BOX_ADDRESS]) {
    for (const match of text.matchAll(pattern)) {
      const address = tidyAddress(match[0]);
      const duplicate = found.some((known) => known.toLowerCase() === address.toLowerCase());
      if (address.length <= 160 && !duplicate && found.length < 5) found.push(address);
    }
  }
  return found;
}

// ───────────────────────────── Social profiles ─────────────────────────────

function firstSegment(url: URL): string {
  return url.pathname.split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
}

type SocialRule = { key: string; hosts: RegExp; accept: (url: URL) => boolean };

const notOneOf = (...blocked: string[]) => (url: URL) => {
  const head = firstSegment(url);
  return head !== "" && !blocked.includes(head);
};

const SOCIAL_RULES: SocialRule[] = [
  { key: "facebook", hosts: /^(m\.)?(facebook|fb)\.com$/, accept: notOneOf("sharer", "sharer.php", "share.php", "share", "dialog", "tr", "plugins", "login", "login.php", "policies", "privacy", "help", "hashtag", "events", "watch") },
  { key: "instagram", hosts: /^instagram\.com$/, accept: notOneOf("p", "reel", "reels", "explore", "accounts", "stories", "tv") },
  { key: "tiktok", hosts: /^tiktok\.com$/, accept: (url) => firstSegment(url).startsWith("@") },
  { key: "youtube", hosts: /^(m\.)?youtube\.com$/, accept: (url) => /^\/(@[^/]+|channel\/|c\/|user\/)/i.test(url.pathname) },
  { key: "linkedin", hosts: /^linkedin\.com$/, accept: (url) => /^\/(company|in|showcase)\/[^/]+/i.test(url.pathname) },
  { key: "x", hosts: /^(mobile\.)?(twitter|x)\.com$/, accept: notOneOf("intent", "share", "home", "hashtag", "search", "i", "login", "signup") },
  { key: "pinterest", hosts: /^([a-z]{2}\.)?pinterest\.(com|ca|co\.uk)$/, accept: notOneOf("pin", "search", "ideas", "login") },
  { key: "yelp", hosts: /^(m\.)?yelp\.com$/, accept: (url) => /^\/biz\/[^/]+/i.test(url.pathname) },
  { key: "nextdoor", hosts: /^nextdoor\.com$/, accept: (url) => /^\/(pages|business|agency-detail)\/[^/]+/i.test(url.pathname) },
  { key: "google", hosts: /^(maps\.google\.com|maps\.app\.goo\.gl|g\.page|goo\.gl)$/, accept: (url) => url.hostname !== "goo.gl" || firstSegment(url) === "maps" },
  { key: "google", hosts: /^google\.com$/, accept: (url) => /^\/maps(\/|$)/i.test(url.pathname) && url.pathname.length + url.search.length > 6 },
  { key: "google", hosts: /^g\.co$/, accept: (url) => firstSegment(url) === "kgs" },
];

/** Names the network a profile link belongs to; share buttons, posts and bare home pages are not profiles. */
export function classifySocialUrl(raw: string): { key: string; url: string } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  for (const rule of SOCIAL_RULES) {
    if (rule.hosts.test(host) && rule.accept(url)) {
      url.hash = "";
      url.protocol = "https:";
      return { key: rule.key, url: url.href };
    }
  }
  return null;
}

export function extractSocialLinks($: CheerioAPI, pageUrl: string): Record<string, string> {
  const base = baseUrl($, pageUrl);
  const links: Record<string, string> = {};
  $("a[href]").each((_, el) => {
    const resolved = resolveUrl($(el).attr("href"), base);
    const social = resolved ? classifySocialUrl(resolved) : null;
    if (social && !(social.key in links)) links[social.key] = social.url;
  });
  return links;
}

// ───────────────────────────── Logos and images ─────────────────────────────

function isDataUri(value: string | undefined): boolean {
  return /^\s*data:/i.test(value ?? "");
}

const SRCSET_SPACE = /[\t\n\f\r ]/;

/**
 * The widest candidate in a srcset, with its declared width (0 for density descriptors).
 * Parsed the way browsers do: image CDNs put commas inside URLs ("width=640,height=427"),
 * so splitting on every comma would cut addresses in half.
 */
function largestFromSrcset(srcset: string | undefined): { url: string; width: number } | null {
  if (!srcset) return null;
  const text = srcset.slice(0, 4000);
  let best: { url: string; width: number } | null = null;
  let i = 0;
  while (i < text.length) {
    while (i < text.length && (SRCSET_SPACE.test(text[i]!) || text[i] === ",")) i++;
    const urlStart = i;
    while (i < text.length && !SRCSET_SPACE.test(text[i]!)) i++;
    let url = text.slice(urlStart, i);
    let descriptor = "";
    if (url.endsWith(",")) {
      url = url.replace(/,+$/, "");
    } else {
      // Descriptors run to the next comma outside parentheses.
      const descriptorStart = i;
      let depth = 0;
      for (; i < text.length; i++) {
        const char = text[i];
        if (char === "(") depth++;
        else if (char === ")") depth = Math.max(0, depth - 1);
        else if (char === "," && depth === 0) break;
      }
      descriptor = text.slice(descriptorStart, i).trim();
      i++;
    }
    // Only web addresses compete: a wide "data:" or "javascript:" candidate must not hide the real one.
    if (!url || (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^https?:/i.test(url))) continue;
    const width = /^\d+w$/i.test(descriptor) ? parseInt(descriptor, 10) : 0;
    if (!best || width > best.width) best = { url, width };
  }
  return best;
}

const LAZY_SRC_ATTRIBUTES = ["data-src", "data-lazy-src", "data-original", "data-lazy", "data-orig-file"];

/** The real image address: lazy-loading themes keep it in a data attribute and put a placeholder in `src`. */
function imageSource(el: Element): { url: string; srcsetWidth: number } | null {
  for (const attribute of LAZY_SRC_ATTRIBUTES) {
    const value = el.attribs[attribute];
    if (value && !isDataUri(value)) return { url: value, srcsetWidth: 0 };
  }
  const fromSet = largestFromSrcset(el.attribs["data-srcset"] ?? el.attribs["data-lazy-srcset"] ?? el.attribs.srcset);
  if (fromSet && fromSet.width > 0) return { url: fromSet.url, srcsetWidth: fromSet.width };
  const src = el.attribs.src;
  if (src && !isDataUri(src)) return { url: src, srcsetWidth: 0 };
  return fromSet ? { url: fromSet.url, srcsetWidth: 0 } : null;
}

function iconSize(el: Element): number {
  return parseInt((el.attribs.sizes ?? "").split(/x/i)[0] ?? "", 10) || 0;
}

/** True for a link to the site's home page ("/", "/index.html", or the absolute root of this host). */
function linksHome(anchor: Element, base: string, site: string): boolean {
  const target = resolveUrl(anchor.attribs.href, base);
  if (!target) return false;
  const url = new URL(target);
  return siteKey(target) === site && /^\/(index\.(html?|php))?$/i.test(url.pathname) && !url.search;
}

/**
 * Whether an image is the site's logo: named or classed so, or the image a site builder marks
 * with `data-logo`, or wrapped in the link back to the home page, as nearly every header logo is.
 */
function mentionsLogo(el: Element, base: string, site: string): boolean {
  const own = `${el.attribs.src ?? ""} ${el.attribs["data-src"] ?? ""} ${el.attribs.alt ?? ""} ${el.attribs.class ?? ""} ${el.attribs.id ?? ""}`;
  if (/logo/i.test(own) || "data-logo" in el.attribs) return true;
  // Themes often put the class on the wrapping link or div instead of the image.
  let parent = el.parent;
  for (let level = 0; level < 2 && parent && parent.type === "tag"; level++, parent = parent.parent) {
    if (/logo|site-branding|navbar-brand|custom-logo/i.test(`${parent.attribs.class ?? ""} ${parent.attribs.id ?? ""}`)) return true;
    if (parent.name === "a" && linksHome(parent, base, site)) return true;
  }
  return false;
}

/** Award, review-site and association logos sit next to the contractor's own and are named like it ("angi-logo.png"). */
const THIRD_PARTY_BADGE = /award|badge|certifi|accredit|partner|member|winner|best-?of|top-?work|\bbbb\b|angi|homeadvisor|nextdoor|google|yelp|houzz|thumbtack|financ|warranty|seal/i;

function isThirdPartyBadge(el: Element, src: string): boolean {
  const file = src.split(/[?#]/)[0]!.split("/").pop() ?? "";
  return THIRD_PARTY_BADGE.test(`${file} ${el.attribs.alt ?? ""} ${el.attribs.title ?? ""}`);
}

/**
 * Logo candidates, best first: the logo the site declares in structured data, images marked
 * as the logo, touch icons (large, square), favicons, and the share image as a last resort.
 */
export function extractLogoCandidates($: CheerioAPI, pageUrl: string, structured?: StructuredData): LogoCandidate[] {
  const base = baseUrl($, pageUrl);
  const site = siteKey(pageUrl);
  const candidates: LogoCandidate[] = [];
  const add = (href: string | null | undefined, source: LogoCandidate["source"]) => {
    if (isDataUri(href ?? "")) return;
    const url = resolveUrl(href, base);
    if (url && !candidates.some((c) => c.url === url) && candidates.length < 12) candidates.push({ url, source });
  };

  for (const business of (structured ?? extractStructuredData($, pageUrl)).businesses) add(business.logo, "jsonld");

  let marked = 0;
  $("img").each((_, el) => {
    if (marked >= 3 || !mentionsLogo(el, base, site)) return;
    const source = imageSource(el);
    if (!source || isThirdPartyBadge(el, source.url)) return;
    add(source.url, "header-logo");
    marked++;
  });

  const bySizeDesc = (a: Element, b: Element) => iconSize(b) - iconSize(a);
  // .ico files cannot be decoded downstream, so they would only waste a candidate slot.
  const usable = (el: Element) => !/\.ico(\?|$)/i.test(el.attribs.href ?? "");
  for (const el of $('link[rel~="apple-touch-icon" i], link[rel~="apple-touch-icon-precomposed" i]').toArray().sort(bySizeDesc)) add(el.attribs.href, "apple-touch-icon");
  for (const el of $('link[rel~="icon" i]').toArray().filter(usable).sort(bySizeDesc)) add(el.attribs.href, "icon");

  add($('meta[property="og:image" i]').first().attr("content"), "og-image");
  return candidates;
}

const NON_CONTENT_IMAGE = /(sprite|icon|logo|pixel|spacer|blank|placeholder|loader|loading|spinner|avatar|gravatar|emoji|badge|button|arrow|star|rating|flag|captcha|track|beacon|1x1|transparent)/i;
const TRACKER_HOSTS = /(^|\.)(facebook\.com|facebook\.net|doubleclick\.net|google-analytics\.com|googletagmanager\.com|googleadservices\.com|googlesyndication\.com|bing\.com|linkedin\.com|analytics\.[a-z.]+|pixel\.[a-z.]+)$/i;
const MIN_IMAGE_WIDTH = 200;
const MIN_IMAGE_HEIGHT = 150;
/** Stands in for the area of images that declare no size, so they rank between small and large ones. */
const UNKNOWN_IMAGE_AREA = 480 * 360;

function pixelAttribute(el: Element, name: "width" | "height"): number {
  const value = el.attribs[name] ?? "";
  return /^\d{1,5}(px)?$/i.test(value.trim()) ? parseInt(value, 10) : 0;
}

function insideChrome(el: Element): boolean {
  for (let parent = el.parent; parent && parent.type === "tag"; parent = parent.parent) {
    if (parent.name === "nav" || parent.name === "footer") return true;
  }
  return false;
}

function isContentImageUrl(url: string): boolean {
  const parsed = new URL(url);
  if (TRACKER_HOSTS.test(parsed.hostname)) return false;
  if (/\.(svg|gif|ico)$/i.test(parsed.pathname)) return false;
  const file = parsed.pathname.split("/").pop() ?? "";
  return !NON_CONTENT_IMAGE.test(file);
}

/**
 * Photos that could show finished work, largest first. Inline data URIs are never returned:
 * small ones are lazy-load placeholders and large ones would bloat every stored snapshot.
 */
export function extractImages($: CheerioAPI, pageUrl: string, limit = 40): ImageCandidate[] {
  const base = baseUrl($, pageUrl);
  const site = siteKey(pageUrl);
  const ranked: { image: ImageCandidate; area: number }[] = [];
  const seen = new Set<string>();
  $("img").each((_, el) => {
    if (insideChrome(el) || mentionsLogo(el, base, site)) return;
    const source = imageSource(el);
    const url = source ? resolveUrl(source.url, base) : null;
    if (!source || !url || seen.has(url) || !isContentImageUrl(url)) return;
    const width = pixelAttribute(el, "width");
    const height = pixelAttribute(el, "height");
    if ((width > 0 && width < MIN_IMAGE_WIDTH) || (height > 0 && height < MIN_IMAGE_HEIGHT)) return;
    seen.add(url);
    const area = width && height ? width * height : source.srcsetWidth ? source.srcsetWidth ** 2 * 0.66 : UNKNOWN_IMAGE_AREA;
    ranked.push({ image: { url, alt: plainText(el.attribs.alt ?? el.attribs.title, 200), width, height }, area });
  });
  // Array.prototype.sort is stable, so equally sized images keep their order on the page.
  return ranked.sort((a, b) => b.area - a.area).slice(0, limit).map((entry) => entry.image);
}

// ───────────────────────────── Links ─────────────────────────────

/** Host name without the "www." prefix, used to decide whether two URLs belong to the same site. */
export function siteKey(url: string): string {
  return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
}

const NON_PAGE_EXTENSION = /\.(pdf|jpe?g|png|gif|webp|svg|avif|zip|docx?|xlsx?|pptx?|mp4|mov|mp3|ics|vcf|xml|json|css|js)$/i;

/** Links to other pages of the same site with their anchor text. */
export function extractLinks($: CheerioAPI, pageUrl: string, limit = 300): PageLink[] {
  const base = baseUrl($, pageUrl);
  const site = siteKey(pageUrl);
  const links = new Map<string, string[]>();
  $("a[href]").each((_, el) => {
    const url = resolveUrl($(el).attr("href"), base);
    if (!url || siteKey(url) !== site || NON_PAGE_EXTENSION.test(new URL(url).pathname)) return;
    const label = collapse($(el).text()) || $(el).attr("aria-label") || $(el).attr("title") || $(el).find("img[alt]").first().attr("alt") || "";
    const text = plainText(label, 120);
    const known = links.get(url);
    if (known === undefined && links.size >= limit) return;
    // The same page is often linked from the menu, a button and a logo: every distinct label says something about it.
    const labels = known ?? [];
    if (text && !labels.some((label) => label.toLowerCase() === text.toLowerCase()) && labels.length < 4) labels.push(text);
    links.set(url, labels);
  });
  return [...links].map(([url, labels]) => ({ url, text: labels.join(" / ").slice(0, 200) }));
}

// ───────────────────────────── Testimonials in markup ─────────────────────────────

const TESTIMONIAL_BLOCK = '[class*="testimonial" i], [id*="testimonial" i], [class*="review" i], [class*="customer-quote" i]';
const AUTHOR_PART = 'cite, [itemprop="author"], [class*="author" i], [class*="reviewer" i], [class*="client-name" i], [class*="customer-name" i], [class*="testimonial-name" i], [class*="review-name" i], [class*="testimonial__name" i]';
const MARKED_QUOTE = 'blockquote, q, [itemprop="reviewBody"], [class*="testimonial-text" i], [class*="testimonial-content" i], [class*="review-text" i], [class*="review-content" i], [class*="review-body" i], [class*="quote" i]';

/** A single testimonial is a small block; anything larger is a wrapper or hostile markup and is not read as one. */
const MAX_TESTIMONIAL_ELEMENTS = 200;
/** Raw characters read from a testimonial: generous for indentation, far below a hostile multi-megabyte text node. */
const TESTIMONIAL_TEXT_LIMITS = { maxNodes: MAX_TESTIMONIAL_ELEMENTS * 4, maxChars: MAX_REVIEW_CHARS * 8 };

/** The elements of a subtree in document order, root excluded, or null when there are more than `limit`. */
function subtreeElements(root: Element, limit: number): Element[] | null {
  const found: Element[] = [];
  const stack: AnyNode[] = [...root.children].reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type !== "tag" && node.type !== "script" && node.type !== "style") continue;
    const el = node as Element;
    if (found.length >= limit) return null;
    found.push(el);
    for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i]!);
  }
  return found;
}

/** Ancestry by parent pointers: cheaper than a descendant search, which would make nested blocks quadratic. */
function isInside(node: AnyNode, ancestor: AnyNode): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) if (parent === ancestor) return true;
  return false;
}

function statedRating(block: Element, elements: Element[]): number {
  const itemprop = elements.find((el) => el.attribs.itemprop === "ratingValue");
  const fromItemprop = itemprop ? toNumber(itemprop.attribs.content ?? walkText([itemprop], () => false, { maxNodes: 20, maxChars: 20 }).text) : null;
  if (fromItemprop !== null && fromItemprop >= 1 && fromItemprop <= 5) return fromItemprop;
  for (const el of elements.filter((candidate) => candidate.attribs["aria-label"] !== undefined || candidate.attribs.title !== undefined).slice(0, 20)) {
    const match = `${el.attribs["aria-label"] ?? ""} ${el.attribs.title ?? ""}`.match(/\b([1-5](?:\.\d)?)\s*(?:out of|\/)\s*5\b/i);
    if (match) return Number(match[1]);
  }
  const filled = (walkText([block], () => false, TESTIMONIAL_TEXT_LIMITS).text.match(/★/g) ?? []).length;
  return filled >= 1 && filled <= 5 ? filled : 0;
}

function testimonialFromBlock($: CheerioAPI, block: Element): ExtractedReview | null {
  const elements = subtreeElements(block, MAX_TESTIMONIAL_ELEMENTS);
  if (!elements) return null;
  const authors = elements.filter((el) => $(el).is(AUTHOR_PART));
  // Nested author markup (<cite><span class="author">) still names one person.
  const outerAuthors = authors.filter((el) => !authors.some((other) => other !== el && isInside(el, other)));
  if (outerAuthors.length !== 1) return null;
  const authorEl = outerAuthors[0]!;
  const author = cleanAuthor(collapse(walkText([authorEl], () => false, { maxNodes: MAX_TESTIMONIAL_ELEMENTS * 4, maxChars: 400 }).text));
  const isQuote = (el: Element) => {
    if (el === authorEl || isInside(el, authorEl) || isInside(authorEl, el)) return false;
    const { text, complete } = walkText([el], () => false, { maxNodes: MAX_TESTIMONIAL_ELEMENTS * 4, maxChars: 400 });
    return !complete || collapse(text).length >= MIN_REVIEW_CHARS;
  };
  const marked = elements.filter((el) => $(el).is(MARKED_QUOTE) && isQuote(el));
  // Plain paragraphs only count when there is exactly one: with two, either could be an intro line rather than the quote.
  const paragraphs = marked.length === 0 ? elements.filter((el) => el.name === "p" && isQuote(el)) : [];
  const quoteEl = marked[0] ?? (paragraphs.length === 1 ? paragraphs[0] : undefined);
  if (!quoteEl || author.length < 2) return null;
  const quote = walkText([quoteEl], isHidden, TESTIMONIAL_TEXT_LIMITS);
  // A quote that does not fit is skipped rather than cut: a shortened quote is no longer verbatim.
  if (!quote.complete) return null;
  const text = cleanQuote(collapse(quote.text).replace(/[★☆]+/g, " "));
  if (text.length < MIN_REVIEW_CHARS || text.length > MAX_REVIEW_CHARS) return null;
  return { author, text, rating: statedRating(block, elements) };
}

/**
 * Testimonials from blocks the site itself marks as testimonials or reviews, each with exactly
 * one quote and one named author. A wrapper around several testimonials is never read as one,
 * which is what keeps an intro paragraph from being paired with somebody's name.
 */
export function extractTestimonials($: CheerioAPI, limit = 30): ExtractedReview[] {
  const blocks = $(TESTIMONIAL_BLOCK).toArray().slice(0, 400);
  const parsed = blocks
    .map((block) => ({ block, review: testimonialFromBlock($, block) }))
    .filter((entry): entry is { block: Element; review: ExtractedReview } => entry.review !== null);
  // A parsed block that holds another parsed block is a wrapper: mark every such ancestor in one walk up from each block.
  const parsedBlocks = new Set<AnyNode>(parsed.map((entry) => entry.block));
  const wrappers = new Set<AnyNode>();
  for (const entry of parsed) {
    for (let parent = entry.block.parent; parent; parent = parent.parent) if (parsedBlocks.has(parent)) wrappers.add(parent);
  }
  const innermost = parsed.filter((entry) => !wrappers.has(entry.block));
  return dedupeReviews(innermost.map((entry) => entry.review)).slice(0, limit);
}

// ───────────────────────────── Whole page ─────────────────────────────

/** Accepts an already parsed document so callers that also read colours parse each page once. */
export function extractPage(html: string | CheerioAPI, pageUrl: string): PageExtract {
  const $ = typeof html === "string" ? loadHtml(html) : html;
  const structured = extractStructuredData($, pageUrl);
  return {
    url: pageUrl,
    meta: extractMeta($, pageUrl),
    structured,
    text: extractText($),
    headings: extractHeadings($),
    phones: extractPhones($),
    emails: extractEmails($),
    addresses: extractAddresses($),
    socialLinks: extractSocialLinks($, pageUrl),
    logoCandidates: extractLogoCandidates($, pageUrl, structured),
    images: extractImages($, pageUrl),
    links: extractLinks($, pageUrl),
    testimonials: extractTestimonials($),
  };
}
