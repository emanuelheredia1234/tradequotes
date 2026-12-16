import "server-only";
import type { Business } from "../db/schema";
import { advertisedBadges } from "../businesses/service";

/**
 * Claims filter for generated ad copy. Advertising law makes both the
 * contractor and the platform answerable for false claims, so anything the
 * business has not confirmed is removed before an ad is rendered or posted:
 * prices and discounts, guarantees, superlatives, "free", licence and
 * insurance claims, response-time promises.
 */

export interface AdFacts {
  freeEstimates: boolean;
  licensed: boolean;
  insured: boolean;
  emergencyService: boolean;
  hasOffer: boolean;
  /** Badges the contractor confirmed, lower-cased. */
  badges: string[];
  yearsInBusiness: number | null;
}

export function adFacts(business: Business): AdFacts {
  const today = new Date().toISOString().slice(0, 10);
  return {
    freeEstimates: business.profile.freeEstimates,
    licensed: business.profile.licensed,
    insured: business.profile.insured,
    emergencyService: business.profile.emergencyService,
    hasOffer: business.profile.offers.some((o) => o.title.trim() && (!o.expires || o.expires >= today)),
    badges: advertisedBadges(business).map((b) => b.toLowerCase()),
    yearsInBusiness: business.profile.yearsInBusiness,
  };
}

interface Rule {
  pattern: RegExp;
  /** The claim is allowed when this returns true. */
  allowed?: (facts: AdFacts) => boolean;
}

const RULES: Rule[] = [
  // Money, discounts and financing terms are never generated; real offers are rendered from the contractor's own text.
  { pattern: /[$€£]\s?\d|\b\d+\s?(%|percent)\s?(off|discount|savings?)\b|\b(half|\d+)\s?off\b|\bsave\s+(up to\s+)?[$\d]/i },
  { pattern: /\b(discount|coupon|promo code|rebate|financing|0%\s?apr|no money down|price match)\b/i, allowed: (f) => f.hasOffer },
  { pattern: /\b(guarantee[ds]?|warrant(y|ies|ied)|money[- ]back|risk[- ]free)\b/i, allowed: (f) => f.badges.some((b) => /guarantee|warrant/.test(b)) },
  { pattern: /(#\s?1\b|\bnumber one\b|\bbest\s+(in|price|rated|roofer|plumber|contractor|company|service)\b|\blowest price|\bcheapest\b|\bunbeatable\b|\btop[- ]rated\b|\baward[- ]winning\b)/i },
  { pattern: /\bfree\b/i, allowed: (f) => f.freeEstimates },
  { pattern: /\blicen[sc]ed\b/i, allowed: (f) => f.licensed },
  { pattern: /\binsured\b/i, allowed: (f) => f.insured },
  { pattern: /\bbonded\b/i, allowed: (f) => f.badges.some((b) => /bonded/.test(b)) },
  { pattern: /\b(24\s?\/\s?7|same[- ]day|next[- ]day|within \d+ (minutes?|hours?)|in \d+ (minutes?|hours?)|emergency service)\b/i, allowed: (f) => f.emergencyService },
  { pattern: /\b\d+\+?\s+years?\b/i, allowed: (f) => f.yearsInBusiness !== null },
  { pattern: /\b(thousands|hundreds|\d{2,}[,\d]*\+?)\s+(of\s+)?(happy |satisfied )?(customers|homeowners|clients|jobs|projects|reviews)\b/i },
  { pattern: /\b(today only|last chance|limited time|ends (today|soon|tonight)|only \d+ (spots?|slots?) left|act now)\b/i, allowed: (f) => f.hasOffer },
];

/** "about a minute" is how long the form takes, not a service promise. */
const SAFE_PHRASES = /\b(in about a minute|in a minute|in 60 seconds|takes about a minute|about 60 seconds)\b/gi;

/** True when the text makes a claim the business has not confirmed. */
export function hasUnsupportedClaim(text: string, facts: AdFacts): boolean {
  const checked = text.replace(SAFE_PHRASES, " ");
  return RULES.some((rule) => rule.pattern.test(checked) && !(rule.allowed?.(facts) ?? false));
}

/**
 * Removes the sentences of a caption that make unsupported claims. Returns the
 * remaining text, possibly empty.
 */
export function cleanCaption(text: string, facts: AdFacts): string {
  const sentences = text
    .replace(/[ \t]+/g, " ")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return sentences.filter((s) => !hasUnsupportedClaim(s, facts)).join(" ");
}

/** A short on-image line is kept whole or dropped: half a headline is worse than a default one. */
export function safeLine(text: string, facts: AdFacts, fallback: string): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  return cleaned && !hasUnsupportedClaim(cleaned.replace(/\*/g, ""), facts) ? cleaned : fallback;
}

/** Hashtags: letters, digits and underscores only, no duplicates, sensible count. */
export function cleanHashtags(tags: string[], max = 7): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = "#" + raw.replace(/^#+/, "").replace(/[^A-Za-z0-9_]/g, "");
    const key = tag.toLowerCase();
    if (tag.length < 3 || tag.length > 40 || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length === max) break;
  }
  return out;
}
