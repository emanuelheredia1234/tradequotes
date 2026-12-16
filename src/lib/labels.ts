import type { BookingStatus, LeadStatus, LeadTiming, PostStatus, PostTargetStatus, SocialPlatform } from "./types";

/** Wording and colour for every status the dashboard shows, so each screen says the same thing. */

export type Tone = "neutral" | "brand" | "ok" | "warn" | "danger" | "info";

export const LEAD_STATUS: Record<LeadStatus, { label: string; tone: Tone; hint: string }> = {
  new: { label: "New", tone: "brand", hint: "Just came in." },
  estimating: { label: "Preparing estimate", tone: "info", hint: "The estimate is being prepared." },
  needs_review: { label: "Needs your review", tone: "warn", hint: "Check the estimate and send it." },
  estimate_sent: { label: "Estimate sent", tone: "info", hint: "Waiting for the customer to open it." },
  viewed: { label: "Estimate viewed", tone: "info", hint: "The customer opened the estimate." },
  booked: { label: "Visit booked", tone: "ok", hint: "The customer picked a time." },
  won: { label: "Won", tone: "ok", hint: "You got the job." },
  lost: { label: "Lost", tone: "neutral", hint: "Did not go ahead." },
  spam: { label: "Spam", tone: "neutral", hint: "Hidden from your numbers." },
};

/** Statuses that still need something from the contractor or the customer. */
export const OPEN_LEAD_STATUSES: LeadStatus[] = ["new", "estimating", "needs_review", "estimate_sent", "viewed", "booked"];

export const TIMING_LABELS: Record<LeadTiming, string> = {
  asap: "As soon as possible",
  two_weeks: "Within 2 weeks",
  flexible: "Flexible",
  researching: "Just researching",
};

export const BOOKING_STATUS: Record<BookingStatus, { label: string; tone: Tone }> = {
  confirmed: { label: "Confirmed", tone: "ok" },
  canceled: { label: "Canceled", tone: "neutral" },
  completed: { label: "Completed", tone: "info" },
  no_show: { label: "No-show", tone: "danger" },
};

export const POST_STATUS: Record<PostStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  scheduled: { label: "Scheduled", tone: "info" },
  publishing: { label: "Publishing", tone: "info" },
  published: { label: "Published", tone: "ok" },
  partial: { label: "Partly published", tone: "warn" },
  failed: { label: "Failed", tone: "danger" },
  canceled: { label: "Canceled", tone: "neutral" },
};

export const POST_TARGET_STATUS: Record<PostTargetStatus, { label: string; tone: Tone }> = {
  pending: { label: "Waiting", tone: "neutral" },
  publishing: { label: "Publishing", tone: "info" },
  published: { label: "Published", tone: "ok" },
  failed: { label: "Failed", tone: "danger" },
  skipped: { label: "Skipped", tone: "neutral" },
  unknown: { label: "Not confirmed", tone: "warn" },
};

export const PLATFORMS: Record<SocialPlatform, { label: string; short: string; video: boolean; image: boolean }> = {
  facebook: { label: "Facebook", short: "FB", video: true, image: true },
  instagram: { label: "Instagram", short: "IG", video: true, image: true },
  google_business: { label: "Google Business Profile", short: "Google", video: false, image: true },
  tiktok: { label: "TikTok", short: "TikTok", video: true, image: true },
  youtube: { label: "YouTube Shorts", short: "YouTube", video: true, image: false },
  linkedin: { label: "LinkedIn", short: "LinkedIn", video: true, image: true },
  pinterest: { label: "Pinterest", short: "Pinterest", video: true, image: true },
  threads: { label: "Threads", short: "Threads", video: true, image: true },
  x: { label: "X", short: "X", video: true, image: true },
  bluesky: { label: "Bluesky", short: "Bluesky", video: true, image: true },
};

/** Order in which platforms are offered: where homeowners find local contractors first. */
export const PLATFORM_ORDER: SocialPlatform[] = ["facebook", "instagram", "google_business", "tiktok", "youtube", "pinterest", "linkedin", "threads", "x", "bluesky"];

/** "facebook" -> "Facebook"; unknown sources are shown tidied up rather than hidden. */
export function sourceLabel(platform: string | null | undefined): string {
  if (!platform) return "Direct";
  const known = PLATFORMS[platform as SocialPlatform];
  if (known) return known.label;
  const special: Record<string, string> = { email: "Email", qr: "QR code", website: "Your website", direct: "Direct" };
  return special[platform] ?? platform.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
