/**
 * Shapes the ads screens exchange with the server. Plain JSON: dates are ISO
 * strings, and every label that depends on the business time zone is
 * formatted on the server so the browser's own clock never shows a wrong day.
 */
import type { Tone } from "../labels";
import type { ConnectedAccount, CreativeFormat, PostStatus, PostTargetStatus, SocialPlatform } from "../types";

export type AdKind = "image" | "video";
export type AdStatus = "queued" | "rendering" | "ready" | "failed";
export type CampaignStatus = "planning" | "rendering" | "ready" | "failed";

/** How an ad's state is worded and coloured in the gallery and on its page. */
export const AD_STATUS: Record<AdStatus, { label: string; tone: Tone }> = {
  queued: { label: "Waiting its turn", tone: "neutral" },
  rendering: { label: "Being made", tone: "info" },
  ready: { label: "Ready", tone: "ok" },
  failed: { label: "Could not be made", tone: "danger" },
};

/** Longest text each editable part of an ad may hold. The on-image limits keep the words readable at feed size. */
export const AD_TEXT_LIMITS = {
  headline: 60,
  subhead: 110,
  cta: 24,
  badge: 22,
  caption: 1500,
  hashtags: 7,
  hashtag: 40,
} as const;

/** How many ads one "Make new ads" request may ask for. */
export const CAMPAIGN_LIMITS = { images: { min: 1, max: 12, default: 6 }, videos: { min: 0, max: 4, default: 2 } } as const;

/** A scheduled post must leave the provider enough time to take it. */
export const MIN_SCHEDULE_LEAD_MINUTES = 10;

/** Formats a still ad can be shown in, in the order the switcher offers them. */
export const AD_FORMAT_ORDER: readonly CreativeFormat[] = ["portrait", "square", "story", "landscape", "pin", "wide"];

/** Where each format is used, in the contractor's words. */
export const AD_FORMAT_USE: Record<CreativeFormat, string> = {
  portrait: "Facebook and Instagram feed",
  square: "Any feed",
  story: "Stories, Reels and TikTok",
  landscape: "Google Business Profile",
  pin: "Pinterest",
  wide: "LinkedIn, X and websites",
};

export const AD_FORMAT_NAMES: Record<CreativeFormat, string> = {
  portrait: "Feed 4:5",
  square: "Square",
  story: "Story 9:16",
  landscape: "Landscape",
  pin: "Pinterest 2:3",
  wide: "Wide 16:9",
};

// ───────────────────────────── Gallery ─────────────────────────────

export interface AdCard {
  id: string;
  campaignId: string | null;
  kind: AdKind;
  status: AdStatus;
  /** Name of the layout, e.g. "Before and after". */
  style: string;
  /** Headline without highlight markers. */
  headline: string;
  thumbUrl: string | null;
  /** Full-size portrait image, or the video file. */
  mediaUrl: string | null;
  /** 0-100 while a render is running; null when unknown. */
  progress: number | null;
  /** The ad is being made again after an edit; the picture shows the previous version until then. */
  updating: boolean;
  error: string | null;
  approved: boolean;
  archived: boolean;
  /** Posts of this ad that went out, and ones waiting for their time. */
  posted: number;
  scheduled: number;
}

export interface CampaignCard {
  id: string;
  name: string;
  status: CampaignStatus;
  /** "Dec 16, 2026", in the business time zone. */
  createdLabel: string;
  /** Plain-language approach, from the plan. */
  strategy: string | null;
  /** Why the campaign failed, or a note such as videos being skipped. */
  note: string | null;
  progress: {
    total: number;
    ready: number;
    failed: number;
    /** 0-100 across planning and rendering. */
    pct: number;
    /** What is happening right now, e.g. "Writing the ads". */
    step: string | null;
  };
  ads: AdCard[];
}

export interface AdsOverview {
  campaigns: CampaignCard[];
  /** Ads put away by the contractor; listed on request. */
  archivedCount: number;
  /** True while any campaign or ad is still being made: the page keeps itself up to date. */
  busy: boolean;
  services: { id: string; name: string }[];
  /** Work photos the ads can be made from. */
  photoCount: number;
  /** False when the server cannot make videos. */
  videoAvailable: boolean;
}

/** Archived ads, newest first. */
export interface ArchivedAds {
  ads: AdCard[];
}

// ───────────────────────────── Detail ─────────────────────────────

export interface AdText {
  headline: string;
  subhead: string;
  cta: string;
  badge: string;
  caption: string;
  hashtags: string[];
}

export interface AdFormatView {
  format: CreativeFormat;
  name: string;
  use: string;
  width: number;
  height: number;
  /** Null until it is rendered for the first time. */
  url: string | null;
}

export interface AdPostSummary {
  id: string;
  status: PostStatus;
  /** "Thu, Dec 17 · 6 pm", in the business time zone. */
  whenLabel: string;
  simulated: boolean;
  results: AdPlatformResult[];
  error: string | null;
  canCancel: boolean;
  canRetry: boolean;
}

export interface AdPlatformResult {
  platform: SocialPlatform;
  label: string;
  status: PostTargetStatus;
  /** Address of the live post; never present for simulated posts. */
  url: string | null;
  error: string | null;
}

export interface AdDetail extends AdCard {
  /** Version of the ad's words; goes up with every change to the picture. */
  revision: number;
  campaignName: string | null;
  text: AdText;
  /** Still ads only. */
  formats: AdFormatView[];
  /** Poster frame of a video. */
  posterUrl: string | null;
  durationSeconds: number | null;
  posts: AdPostSummary[];
  /** False when no publishing key is configured. */
  live: boolean;
}

// ───────────────────────────── Publishing ─────────────────────────────

export interface PublishPlatform {
  platform: SocialPlatform;
  label: string;
  /** Connected account name. */
  account: string | null;
  publishable: boolean;
  /** Why it cannot be used, in the contractor's words. */
  message: string | null;
  /** Where to fix it; null when nothing can be done (the platform does not take this kind of ad). */
  fixHref: string | null;
}

export interface PlatformPreview {
  text: string;
  title: string | null;
  firstComment: string | null;
  /** Where the link to the quote page goes on this platform. */
  placement: string;
}

export interface PublishOptions {
  live: boolean;
  timezone: string;
  /** "Eastern time" style name of the business time zone. */
  timezoneLabel: string;
  platforms: PublishPlatform[];
  previews: Partial<Record<SocialPlatform, PlatformPreview>>;
  /** Stands in the previews for each post's own tracked link, which is created with the post. */
  linkPlaceholder: string;
  /** Next day without a post, at a sensible hour, in the business time zone. */
  suggested: { date: string; time: string; label: string };
  /** Today's date in the business time zone, yyyy-mm-dd. */
  today: string;
}

// ───────────────────────────── Scheduled and posted ─────────────────────────────

export interface AdPostRow extends AdPostSummary {
  /** yyyy-mm-dd in the business time zone. */
  day: string;
  /** "6 pm". */
  timeLabel: string;
  ad: { id: string; kind: AdKind; title: string; thumbUrl: string | null };
}

export interface CalendarDay {
  date: string;
  /** "Mon 14". */
  label: string;
  today: boolean;
  past: boolean;
  postIds: string[];
}

export interface AdPostsPage {
  posts: AdPostRow[];
  /** Four weeks from the start of this week, Monday first. */
  weeks: { label: string; days: CalendarDay[] }[];
  live: boolean;
}

// ───────────────────────────── Results ─────────────────────────────

export interface AdResultRow {
  postId: string;
  ad: { id: string; kind: AdKind; title: string; thumbUrl: string | null };
  platforms: SocialPlatform[];
  status: PostStatus;
  publishedLabel: string | null;
  clicks: number;
  requests: number;
  bookings: number;
  won: number;
  wonCents: number;
}

export interface AdResultsPage {
  days: number;
  rows: AdResultRow[];
  totals: { clicks: number; requests: number; bookings: number; won: number; wonCents: number };
}

// ───────────────────────────── Social accounts settings ─────────────────────────────

export interface SocialAccountView {
  platform: SocialPlatform;
  label: string;
  name: string;
  healthy: boolean;
}

export interface SocialTargetView {
  platform: SocialPlatform;
  label: string;
  /** What is chosen, e.g. "Facebook Page". */
  noun: string;
  /** False for LinkedIn, where no choice posts to the member's own profile. */
  required: boolean;
  selectedId: string | null;
  options: { id: string; name: string }[];
  /** The list could not be read just now. */
  unavailable: boolean;
}

export interface BioLinkView {
  platform: SocialPlatform;
  label: string;
  url: string;
  /** Where in the platform's profile settings the link goes. */
  where: string;
}

export interface SocialSettingsView {
  live: boolean;
  accounts: SocialAccountView[];
  /** Connected platforms that post to a page, board or location. Null when the lists could not be read. */
  targets: SocialTargetView[] | null;
  bioLinks: BioLinkView[];
  /** "Checked 2 minutes ago". */
  syncedLabel: string | null;
}

/** The part of the social routes' answer the settings page reads after a sync. */
export interface SocialSyncReply {
  accounts: ConnectedAccount[];
}
