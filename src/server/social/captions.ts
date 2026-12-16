import "server-only";
import type { CreativeCopy, SocialPlatform } from "@/lib/types";
import { licenseLine } from "../businesses/service";
import type { Business } from "../db/schema";

/**
 * Per-platform post texts.
 *
 * Where the call to action and the link go follows what each platform does
 * with links (lead-generation playbook, sections 6.3 and 6.4):
 * - Instagram, TikTok, YouTube Shorts: caption links are dead, so the caption
 *   points to the profile link and carries no URL.
 * - Facebook: the tracked link goes in the first comment (link posts are
 *   being limited on Pages; comments are not).
 * - LinkedIn, Threads, Bluesky: the tracked link goes in the text.
 * - X: the provider strips every URL, so none is written.
 * - Pinterest: the Pin's destination link.
 * - Google Business: the action button; the text never carries a phone
 *   number, email, handle or URL (Google removes such posts).
 *
 * Every platform in a request gets its own override fields, so no platform
 * ever falls back to another one's text through the generic `title`.
 */

export interface ComposeInput {
  business: Pick<Business, "profile" | "region">;
  copy: CreativeCopy;
  kind: "image" | "video";
  /** Tracked short link per platform. Its keys are the platforms written for, unless `platforms` is given. */
  links: Partial<Record<SocialPlatform, string>>;
  /** Permanent profile links per platform, for the platforms whose captions cannot link. */
  bioLinks: Record<string, string>;
  platforms?: readonly SocialPlatform[];
  /** Caption edited by the contractor; replaces the generated one. */
  caption?: string | null;
}

export interface PlatformText {
  /** Main text as published. */
  text: string;
  title?: string;
  firstComment?: string;
  /** Clickable link attached to the post itself (comment, text, Pin destination or button). */
  link?: string;
  /** Profile link the caption refers to when it says "link in bio". */
  bioLink?: string;
}

export interface ComposedTexts {
  /** Form fields, keyed by the provider's field names. */
  fields: Record<string, string>;
  /** Repeated form fields, keyed with their "[]" suffix. */
  lists: Record<string, string[]>;
  preview: Partial<Record<SocialPlatform, PlatformText>>;
}

type Unit = "chars" | "bytes" | "weighted";

interface Limit {
  max: number;
  /**
   * chars = UTF-16 code units (how TikTok and LinkedIn count; never fewer than code points, so safe everywhere).
   * bytes = UTF-8. weighted = X's count, where most characters outside Latin and common punctuation (CJK, emoji) count twice.
   */
  unit: Unit;
}

/** Limits from the provider's character-limits reference. */
export const TEXT_LIMITS = {
  instagram: { max: 2200, unit: "chars" },
  facebook: { max: 63_206, unit: "chars" },
  facebookReelTitle: { max: 255, unit: "chars" },
  facebookComment: { max: 8000, unit: "chars" },
  linkedin: { max: 3000, unit: "chars" },
  linkedinTitle: { max: 400, unit: "chars" },
  tiktokVideo: { max: 2200, unit: "chars" },
  tiktokPhotoTitle: { max: 90, unit: "chars" },
  tiktokPhotoDescription: { max: 4000, unit: "chars" },
  youtubeTitle: { max: 100, unit: "chars" },
  youtubeDescription: { max: 5000, unit: "bytes" },
  x: { max: 280, unit: "weighted" },
  threads: { max: 500, unit: "bytes" },
  bluesky: { max: 300, unit: "chars" },
  pinterestTitle: { max: 100, unit: "chars" },
  pinterestDescription: { max: 800, unit: "chars" },
  googleBusiness: { max: 1500, unit: "chars" },
  altText: { max: 1000, unit: "chars" },
  pinterestAltText: { max: 500, unit: "chars" },
  genericTitle: { max: 100, unit: "chars" },
} as const satisfies Record<string, Limit>;

/** How many hashtags each platform's text carries at most. Google Business posts carry none. */
const HASHTAG_CAP: Record<SocialPlatform, number> = {
  instagram: 10,
  tiktok: 6,
  facebook: 3,
  linkedin: 3,
  pinterest: 5,
  youtube: 3,
  threads: 1,
  x: 2,
  bluesky: 2,
  google_business: 0,
};

/**
 * Hashtags Instagram restricts (provider's list, trade-plausible and neutral
 * entries only). Using one can hide the post from hashtag pages.
 */
const INSTAGRAM_RESTRICTED = new Set([
  "adulting", "alone", "always", "armparty", "besties", "boho", "brain", "costumes", "date", "dating", "desk", "dm", "elevator",
  "gloves", "happythanksgiving", "hardworkpaysoff", "humpday", "hustler", "iphonegraphy", "italiano", "kansas", "killingit",
  "master", "models", "newyearsday", "pushups", "saltwater", "shower", "single", "snowstorm", "stranger", "streetphoto",
  "swole", "teens", "thought", "todayimwearing", "valentinesday", "workflow",
]);

const MAX_YOUTUBE_TAGS = 15;
const YOUTUBE_TAGS_TOTAL = 500;

const byteLength = (text: string) => Buffer.byteLength(text, "utf8");

/** Code point ranges X counts as one; everything else counts as two (twitter-text's default configuration). */
const X_LIGHT_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x10ff],
  [0x2000, 0x200d],
  [0x2010, 0x201f],
  [0x2032, 0x2037],
];

function weightedLength(text: string): number {
  let total = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    total += X_LIGHT_RANGES.some(([from, to]) => code >= from && code <= to) ? 1 : 2;
  }
  return total;
}

export function measure(text: string, unit: Unit): number {
  if (unit === "bytes") return byteLength(text);
  if (unit === "weighted") return weightedLength(text);
  return text.length;
}

/**
 * Shortens text to a limit at the last sentence end that fits, else at the
 * last word that fits (marked with an ellipsis). Never cuts inside a word or a
 * surrogate pair unless a single word is longer than the limit.
 */
export function trimToFit(text: string, limit: Limit): string {
  const clean = text.trim();
  if (measure(clean, limit.unit) <= limit.max) return clean;

  let best = "";
  const sentenceEnd = /[.!?…]+["')\]]*(?=\s|$)|\n+/g;
  for (let match = sentenceEnd.exec(clean); match; match = sentenceEnd.exec(clean)) {
    const candidate = clean.slice(0, match.index + match[0].length).trimEnd();
    if (measure(candidate, limit.unit) > limit.max) break;
    best = candidate;
  }
  if (best) return best;

  const ellipsis = "…";
  const room = limit.max - measure(ellipsis, limit.unit);
  if (room <= 0) return "";
  const wordEnd = /\s+/g;
  for (let match = wordEnd.exec(clean); match; match = wordEnd.exec(clean)) {
    const candidate = clean.slice(0, match.index).replace(/[\s,;:–—-]+$/, "");
    if (measure(candidate, limit.unit) > room) break;
    best = candidate;
  }
  if (best) return best + ellipsis;

  // One unbroken run longer than the limit: cut by code point so no character is split.
  let out = "";
  for (const char of clean) {
    if (measure(out + char, limit.unit) > room) break;
    out += char;
  }
  return out ? out + ellipsis : "";
}

const URL_PATTERN = /(?:https?:\/\/|www\.)\S+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|co|us|io|biz|info|pro|services|ca|uk)\b(?:\/\S*)?/i;
/** Seven or more digits with the separators phone numbers are written with, in any country's format. Dropping a sentence with some other long number is the safe mistake. */
const PHONE_PATTERN = /(?:\d[\s().+-]{0,3}){6}\d/;
const EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const HANDLE_PATTERN = /(?:^|\s)@[\w.]{2,}/;

function tidy(text: string): string {
  return text
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/ +([.,!?;:])/g, "$1")
    .trim();
}

/**
 * Splits into sentences and line breaks, keeping every character. A sentence
 * ends at punctuation followed by white space, so "3.5 squares" and
 * "example.com/q" stay whole.
 */
function sentencesOf(text: string): string[] {
  return text.match(/[^\n]+?(?:[.!?…]+["')\]]*(?=\s|$)|(?=\n|$))|\n+/g) ?? [];
}

const isLineBreak = (piece: string) => /^\n+$/.test(piece);

/** Removes whole sentences, so no half sentence ("Call us at .") is left behind. */
function dropSentences(text: string, drop: (sentence: string) => boolean): string {
  return tidy(
    sentencesOf(text)
      .filter((piece) => isLineBreak(piece) || !drop(piece))
      .join(""),
  );
}

/** For platforms where a URL in the text is dead weight or gets stripped by the provider. */
export function withoutUrls(text: string): string {
  return dropSentences(text, (sentence) => URL_PATTERN.test(sentence));
}

/** Google removes posts whose text carries contact details; the action button is the contact route there. */
export function withoutContactDetails(text: string): string {
  return dropSentences(text, (sentence) => PHONE_PATTERN.test(sentence) || EMAIL_PATTERN.test(sentence) || HANDLE_PATTERN.test(sentence) || URL_PATTERN.test(sentence));
}

/** A phone number written the way people write one: separated groups, brackets or a country code. */
const FORMATTED_PHONE = /(?:\+\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]\d{2,4}[\s.-]\d{3,4}/;

/**
 * The licence line for Google Business. The line is a legal requirement and a licence number is often a long
 * run of digits, so a bare number stays. The field is free text, though, and a line that carries an email,
 * address, handle or a written-out phone number is not a licence: it is left out rather than get the post removed.
 */
function licenceForGoogle(line: string): string {
  return EMAIL_PATTERN.test(line) || URL_PATTERN.test(line) || HANDLE_PATTERN.test(line) || FORMATTED_PHONE.test(line) ? "" : line;
}

/** "#RoofRepair" from "roof repair", "#roofing" from "#Roofing!"; drops empties and case-insensitive repeats. */
export function normaliseHashtags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const word = tag.replace(/[^\p{L}\p{N}_]+/gu, "");
    if (word.length < 2 || /^\d+$/.test(word) || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    out.push("#" + word);
  }
  return out;
}

function hashtagsFor(platform: SocialPlatform, tags: readonly string[]): string[] {
  const allowed = platform === "instagram" ? tags.filter((tag) => !INSTAGRAM_RESTRICTED.has(tag.slice(1).toLowerCase())) : tags;
  return allowed.slice(0, HASHTAG_CAP[platform]);
}

/**
 * Body, fixed lines (call to action, licence) and hashtags joined to fit a limit.
 * Hashtags go first, one at a time from the end; only then is the body
 * shortened. Fixed lines are kept: one is the reason for the post and the
 * other is a legal requirement in some states.
 */
export function assemble(parts: { body: string; fixed: readonly string[]; hashtags: readonly string[] }, limit: Limit): string {
  const fixed = parts.fixed.filter(Boolean);
  const join = (body: string, tags: readonly string[]) => [body, ...fixed, tags.join(" ")].filter(Boolean).join("\n\n");
  const tags = [...parts.hashtags];
  while (tags.length && measure(join(parts.body, tags), limit.unit) > limit.max) tags.pop();
  const full = join(parts.body, tags);
  if (measure(full, limit.unit) <= limit.max) return full;

  const fixedOnly = join("", []);
  const room = limit.max - measure(fixedOnly, limit.unit) - measure("\n\n", limit.unit);
  const body = room > 0 ? trimToFit(parts.body, { max: room, unit: limit.unit }) : "";
  // A limit too small even for the fixed lines: shorten them as one text rather than exceed it.
  return body ? join(body, []) : trimToFit(fixedOnly, limit);
}

function youtubeTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  let total = 0;
  for (const tag of tags) {
    const word = tag.slice(1);
    // YouTube counts the separators between tags towards its 500-character total.
    const cost = word.length + (out.length ? 1 : 0);
    if (out.length >= MAX_YOUTUBE_TAGS || total + cost > YOUTUBE_TAGS_TOTAL) break;
    out.push(word);
    total += cost;
  }
  return out;
}

function firstSentence(text: string): string {
  return (sentencesOf(text).find((piece) => piece.trim() !== "") ?? text).trim();
}

export function composeTexts(input: ComposeInput): ComposedTexts {
  const { business, copy, kind, links, bioLinks } = input;
  const platforms = [...new Set(input.platforms ?? (Object.keys(links) as SocialPlatform[]))];
  const has = (platform: SocialPlatform) => platforms.includes(platform);

  const caption = tidy(input.caption?.trim() || copy.caption);
  const short = tidy(copy.shortCaption) || firstSentence(caption);
  const headline = tidy(copy.title) || firstSentence(caption);
  const tags = normaliseHashtags(copy.hashtags);
  const licence = licenseLine(business) ?? "";
  const alt = tidy(copy.altText) || headline;
  // "Free" is a claim: it appears only when the contractor confirmed that estimates cost nothing.
  const offer = business.profile.freeEstimates ? "free estimate" : "estimate";

  const fields: Record<string, string> = {};
  const lists: Record<string, string[]> = {};
  const preview: Partial<Record<SocialPlatform, PlatformText>> = {};
  const text = (platform: SocialPlatform, body: string, cta: string, limit: Limit) => assemble({ body, fixed: [cta, licence], hashtags: hashtagsFor(platform, tags) }, limit);
  const altFor = (limit: Limit) => trimToFit(alt, limit);

  // Generic fallback. Required by YouTube, and the only field Google Business reads (set below when it is in the request).
  fields.title = trimToFit(withoutContactDetails(headline) || headline, TEXT_LIMITS.genericTitle);

  if (has("instagram")) {
    const body = text("instagram", withoutUrls(caption), `Tap the link in our bio to get your ${offer}.`, TEXT_LIMITS.instagram);
    fields.instagram_description = body;
    if (kind === "image") fields.instagram_alt_text = altFor(TEXT_LIMITS.altText);
    preview.instagram = { text: body, bioLink: bioLinks.instagram };
  }

  if (has("facebook")) {
    const link = links.facebook;
    const cta = link ? `Get your ${offer}: the link is in the first comment.` : `Message us to get your ${offer}.`;
    const body = text("facebook", caption, cta, TEXT_LIMITS.facebook);
    fields.facebook_description = body;
    // A Reel has a short title of its own; a photo post has one caption, sent under both names because their precedence is undocumented.
    fields.facebook_title = kind === "video" ? trimToFit(headline, TEXT_LIMITS.facebookReelTitle) : body;
    if (kind === "image") fields.facebook_alt_text = altFor(TEXT_LIMITS.altText);
    preview.facebook = { text: body };
    if (link) {
      const comment = trimToFit(`Get your ${offer} here: ${link}`, TEXT_LIMITS.facebookComment);
      fields.facebook_first_comment = comment;
      preview.facebook = { text: body, firstComment: comment, link };
    }
  }

  if (has("linkedin")) {
    const link = links.linkedin;
    const body = text("linkedin", caption, link ? `Get your ${offer}: ${link}` : `Message us to get your ${offer}.`, TEXT_LIMITS.linkedin);
    fields.linkedin_description = body;
    fields.linkedin_title = trimToFit(headline, TEXT_LIMITS.linkedinTitle);
    if (kind === "image") fields.linkedin_alt_text = altFor(TEXT_LIMITS.altText);
    preview.linkedin = { text: body, title: fields.linkedin_title, link };
  }

  if (has("threads")) {
    const link = links.threads;
    const body = text("threads", short, link ? `Get your ${offer}: ${link}` : `Message us to get your ${offer}.`, TEXT_LIMITS.threads);
    fields.threads_title = body;
    if (kind === "image") fields.threads_alt_text = altFor(TEXT_LIMITS.altText);
    preview.threads = { text: body, link };
  }

  if (has("bluesky")) {
    const link = links.bluesky;
    const body = text("bluesky", short, link ? `Get your ${offer}: ${link}` : `Message us to get your ${offer}.`, TEXT_LIMITS.bluesky);
    fields.bluesky_title = body;
    if (kind === "image") fields.bluesky_alt_text = altFor(TEXT_LIMITS.altText);
    preview.bluesky = { text: body, link };
  }

  if (has("x")) {
    const body = text("x", withoutUrls(short), `Get your ${offer}: the link is in our profile.`, TEXT_LIMITS.x);
    fields.x_title = body;
    if (kind === "image") fields.x_alt_text = altFor(TEXT_LIMITS.altText);
    preview.x = { text: body, bioLink: bioLinks.x };
  }

  if (has("pinterest")) {
    const link = links.pinterest;
    const body = text("pinterest", caption, `Tap through to get your ${offer}.`, TEXT_LIMITS.pinterestDescription);
    fields.pinterest_title = trimToFit(headline, TEXT_LIMITS.pinterestTitle);
    fields.pinterest_description = body;
    fields.pinterest_alt_text = altFor(TEXT_LIMITS.pinterestAltText);
    if (link) fields.pinterest_link = link;
    preview.pinterest = { text: body, title: fields.pinterest_title, link };
  }

  if (has("tiktok")) {
    const cta = `Tap the link in our bio to get your ${offer}.`;
    const clean = withoutUrls(caption);
    if (kind === "video") {
      const body = text("tiktok", clean, cta, TEXT_LIMITS.tiktokVideo);
      fields.tiktok_title = body;
      preview.tiktok = { text: body, bioLink: bioLinks.tiktok };
    } else {
      const body = text("tiktok", clean, cta, TEXT_LIMITS.tiktokPhotoDescription);
      fields.tiktok_title = trimToFit(withoutUrls(headline) || headline, TEXT_LIMITS.tiktokPhotoTitle);
      fields.tiktok_description = body;
      preview.tiktok = { text: body, title: fields.tiktok_title, bioLink: bioLinks.tiktok };
    }
  }

  if (has("youtube")) {
    const body = text("youtube", withoutUrls(caption), `Get your ${offer}: the link is on our channel page.`, TEXT_LIMITS.youtubeDescription);
    fields.youtube_title = trimToFit(headline, TEXT_LIMITS.youtubeTitle);
    fields.youtube_description = body;
    const ytTags = youtubeTags(tags);
    if (ytTags.length) lists["tags[]"] = ytTags;
    preview.youtube = { text: body, title: fields.youtube_title, bioLink: bioLinks.youtube };
  }

  if (has("google_business")) {
    const link = links.google_business;
    const cta = link ? `Use the Book button to get your ${offer}.` : "";
    const body = assemble({ body: withoutContactDetails(short) || withoutContactDetails(headline), fixed: [cta, licenceForGoogle(licence)], hashtags: [] }, TEXT_LIMITS.googleBusiness);
    // There is no Google Business text field: the generic title is the post.
    fields.title = body;
    if (link) {
      fields.gbp_cta_type = "BOOK";
      fields.gbp_cta_url = link;
    }
    preview.google_business = { text: body, link };
  }

  return { fields, lists, preview };
}
