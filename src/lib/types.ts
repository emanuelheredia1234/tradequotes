/**
 * Domain types shared by server and client code.
 * Anything stored in a jsonb column is declared here so the database schema,
 * services, API routes and UI all agree on one shape.
 */

// ───────────────────────────── Trades & price book ─────────────────────────────

export type ServiceUnit =
  | "job"
  | "sqft"
  | "linear_ft"
  | "hour"
  | "each"
  | "room"
  | "square"
  | "cubic_yard"
  | "visit";

/** What an answer does to the price. All money is whole US dollars. */
export interface PriceEffect {
  /** Sets the quantity (only one question per service may do this). */
  qty?: number;
  multiply?: number;
  addLow?: number;
  addHigh?: number;
}

export interface QuestionOption extends PriceEffect {
  value: string;
  label: string;
}

interface QuestionBase {
  key: string;
  label: string;
  required?: boolean;
  help?: string;
}

export type ServiceQuestion =
  | (QuestionBase & { type: "number"; unit?: string; min?: number; max?: number; role?: "quantity" })
  | (QuestionBase & { type: "select"; options: QuestionOption[] })
  | (QuestionBase & { type: "boolean"; whenTrue?: PriceEffect })
  | (QuestionBase & { type: "text" });

export type AdAngleKind =
  | "offer"
  | "proof"
  | "urgency"
  | "seasonal"
  | "education"
  | "before_after"
  | "local"
  | "pain_point";

export interface TradePackService {
  key: string;
  name: string;
  description: string;
  unit: ServiceUnit;
  unitLabel: string;
  priceLow: number;
  priceHigh: number;
  minCharge: number;
  defaultQty: number;
  durationHint: string;
  urgent: boolean;
  questions: ServiceQuestion[];
}

export interface TradePack {
  id: string;
  name: string;
  customerNoun: string;
  aliases: string[];
  services: TradePackService[];
  adAngles: { kind: AdAngleKind; headline: string; subhead: string; cta: string }[];
  seasonalHooks: { months: number[]; hook: string }[];
  hashtags: string[];
  trustBadges: string[];
  emergencyKeywords: string[];
  faq: { q: string; a: string }[];
}

// ───────────────────────────── Business profile ─────────────────────────────

export type FontPairId = "bold" | "impact" | "strong" | "modern" | "friendly" | "classic" | "editorial";

export interface BrandKit {
  colors: {
    /** Main brand color: buttons, panels. */
    primary: string;
    /** Supporting color for accents and highlights. */
    accent: string;
    /** Dark neutral used for text and dark panels. */
    ink: string;
    /** Light neutral used for backgrounds. */
    paper: string;
  };
  fontPair: FontPairId;
  /** One line describing voice, e.g. "friendly, straight-talking, local". */
  tone: string;
  tagline: string;
}

export interface Review {
  author: string;
  text: string;
  rating: number;
  /** Where it came from: "website", "google", "facebook", "manual". */
  source: string;
}

export interface Offer {
  title: string;
  details: string;
  /** ISO date (yyyy-mm-dd) or null when open-ended. */
  expires: string | null;
}

export interface BusinessProfile {
  about: string;
  /** Short proof points, e.g. "Family owned since 2009". Only facts the contractor confirmed or the website states. */
  usps: string[];
  yearsInBusiness: number | null;
  licenseNumber: string | null;
  licensed: boolean;
  insured: boolean;
  serviceAreas: string[];
  offers: Offer[];
  reviews: Review[];
  rating: { value: number; count: number; source: string } | null;
  /** Badges shown on the quote page and in ads, e.g. "Free Estimates". */
  badges: string[];
  emergencyService: boolean;
  socialLinks: Record<string, string>;
  /** First name of the owner or main contact, used to sign emails. */
  ownerName: string;
  /** Contractor confirmed that estimates and estimate visits are free of charge. */
  freeEstimates: boolean;
}

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export interface TimeWindow {
  /** 24h "HH:mm" in the business time zone. */
  start: string;
  end: string;
}

export interface BookingSettings {
  enabled: boolean;
  /** How long an on-site estimate visit takes (shown to the customer). */
  visitMinutes: number;
  /** Length of the arrival window offered, e.g. 120 for "9-11 am". */
  windowMinutes: number;
  /** Spacing between the starts of consecutive windows. */
  slotStepMinutes: number;
  /** Bookings accepted in the same window (number of crews or estimators). */
  capacityPerWindow: number;
  minNoticeHours: number;
  maxDaysAhead: number;
  maxPerDay: number;
  /** Ask for a phone number when booking. */
  requirePhone: boolean;
  hours: Record<Weekday, TimeWindow[]>;
  /** Inclusive local dates (yyyy-mm-dd) with no availability. */
  timeOff: { from: string; to: string; label?: string }[];
}

export interface EstimateSettings {
  /** auto: email the estimate immediately. review: contractor approves first. */
  mode: "auto" | "review";
  validDays: number;
  /** Estimates above this total always wait for review. Null disables the cap. */
  autoSendMaxCents: number | null;
  /** When true the AI may only price items that exist in the price book. */
  priceBookOnly: boolean;
  /** Show good / better / best options when a service has a grade or material question. */
  showTiers: boolean;
  /** Extra text shown under every estimate. */
  disclaimer: string;
}

export interface FollowUpSettings {
  enabled: boolean;
  /** Hours after the estimate was sent for each follow-up email. */
  stepsHours: number[];
  /** Also remind two days before the estimate expires. */
  expiryReminder: boolean;
  /** Local hours between which follow-ups may be sent (24h clock). */
  quietStart: number;
  quietEnd: number;
  /** Hours before an appointment at which reminders go out. */
  reminderHours: number[];
}

export interface FormSettings {
  headline: string;
  subhead: string;
  requirePhone: boolean;
  requireAddress: boolean;
  showGallery: boolean;
  showReviews: boolean;
  thankYou: string;
}

export interface NotificationSettings {
  /** Extra recipients besides the account owner. */
  emails: string[];
  newLead: boolean;
  newBooking: boolean;
}

export interface BusinessSettings {
  estimate: EstimateSettings;
  booking: BookingSettings;
  followUps: FollowUpSettings;
  form: FormSettings;
  notifications: NotificationSettings;
}

export type OnboardingStep = "website" | "photos" | "brand" | "pricing" | "social" | "campaign";

/**
 * Claims the contractor's website appears to make. They are only suggestions:
 * ads, emails and public pages use the profile, and nothing here reaches the
 * profile until the contractor confirms it.
 */
export interface ProfileSuggestions {
  licensed: boolean;
  insured: boolean;
  freeEstimates: boolean;
  emergencyService: boolean;
  licenseNumber: string | null;
  yearsInBusiness: number | null;
  rating: { value: number; count: number; source: string } | null;
  offers: Offer[];
  badges: string[];
  /** ISO time of the website reading that produced them. */
  foundAt: string;
}

export interface OnboardingState {
  completed: OnboardingStep[];
  dismissed: boolean;
  /** Last website analysis result, for the status UI. */
  websiteAnalysis: { status: "idle" | "running" | "done" | "failed"; error?: string; finishedAt?: string } | null;
  /** Waiting for the contractor's confirmation; null or absent once reviewed. */
  suggestions?: ProfileSuggestions | null;
}

// ───────────────────────────── Social publishing ─────────────────────────────

export type SocialPlatform =
  | "facebook"
  | "instagram"
  | "tiktok"
  | "youtube"
  | "linkedin"
  | "x"
  | "threads"
  | "pinterest"
  | "google_business"
  | "bluesky";

export interface ConnectedAccount {
  platform: SocialPlatform;
  /** Display name / handle reported by the provider. */
  name: string;
  avatarUrl?: string | null;
  /** False when the provider says the connection expired and must be redone. */
  healthy: boolean;
}

export interface SocialState {
  /** Profile name at the publishing provider; null until first connect. */
  profile: string | null;
  accounts: ConnectedAccount[];
  /** Chosen targets where a platform has several (page, board, location). */
  targets: {
    facebookPageId?: string;
    linkedinPageId?: string;
    pinterestBoardId?: string;
    googleBusinessLocationId?: string;
  };
  syncedAt: string | null;
}

// ───────────────────────────── Media ─────────────────────────────

export type AssetKind =
  | "work_photo"
  | "logo"
  | "site_image"
  | "lead_photo"
  | "creative_image"
  | "creative_video"
  | "creative_thumb"
  | "audio";

export interface PhotoAnalysis {
  /** One sentence describing what is shown. */
  caption: string;
  /** Best matching service key from the price book, if any. */
  serviceKey: string | null;
  /** before = unfinished/old state, after = finished result, progress = work under way. */
  stage: "before" | "after" | "progress" | "team" | "other";
  /** 1-5: how well it works as ad imagery (sharp, well lit, shows the work). */
  quality: number;
  /** Normalised focal point (0-1) used for cropping. */
  focus: { x: number; y: number };
  /** True when faces of identifiable people are prominent. */
  hasPeople: boolean;
  /** Asset id of the matching before/after partner, when detected. */
  pairId: string | null;
  tags: string[];
}

// ───────────────────────────── Creatives ─────────────────────────────

export type CreativeFormat = "portrait" | "square" | "story" | "landscape" | "pin" | "wide";

export const CREATIVE_FORMATS: Record<CreativeFormat, { width: number; height: number; label: string }> = {
  portrait: { width: 1080, height: 1350, label: "Feed 4:5" },
  square: { width: 1080, height: 1080, label: "Square 1:1" },
  story: { width: 1080, height: 1920, label: "Story / Reel 9:16" },
  landscape: { width: 1200, height: 900, label: "Landscape 4:3" },
  pin: { width: 1000, height: 1500, label: "Pin 2:3" },
  wide: { width: 1600, height: 900, label: "Wide 16:9" },
};

export type ImageTemplateId =
  | "hero"
  | "split"
  | "before_after"
  | "review"
  | "collage"
  | "offer"
  | "checklist"
  | "instant_quote"
  | "service_area"
  | "trust";

export type VideoTemplateId = "showcase" | "before_after_reveal" | "offer_promo" | "review_spotlight" | "tips";

export interface CreativeSpec {
  template: ImageTemplateId | VideoTemplateId;
  angle: AdAngleKind;
  /** Asset ids, in the order the template uses them. */
  photoIds: string[];
  headline: string;
  subhead: string;
  cta: string;
  /** Small label such as "FREE ESTIMATES"; empty for none. */
  badge: string;
  /** List items for checklist / tips templates. */
  bullets: string[];
  /** Only for review templates; must be a real review. */
  review: Review | null;
  /** Per-photo captions for the showcase video. */
  photoCaptions: string[];
  music: "none" | "upbeat" | "warm" | "driving";
  /** Seed so re-renders of the same spec look identical. */
  seed: number;
}

export interface CreativeCopy {
  /** Default caption without hashtags or link. */
  caption: string;
  /** Short variant for platforms with tight limits (X, Google Business). */
  shortCaption: string;
  /** Title for platforms that need one (YouTube, Pinterest). */
  title: string;
  hashtags: string[];
  altText: string;
}

// ───────────────────────────── Posts ─────────────────────────────

export type PostStatus = "draft" | "scheduled" | "publishing" | "published" | "partial" | "failed" | "canceled";

export type PostTargetStatus = "pending" | "publishing" | "published" | "failed" | "skipped" | "unknown";

/** Per-platform outcome summary kept on the post for display. The detailed record is the post_targets table. */
export interface PlatformResult {
  platform: SocialPlatform;
  status: PostTargetStatus;
  url?: string | null;
  postId?: string | null;
  /** Plain-language explanation for the contractor; never a raw provider message. */
  error?: string | null;
  /** What the contractor can do about a failure. */
  action?: "reconnect" | "fix_content" | "wait" | "check_account" | "upgrade" | null;
}

/** Which rendition of a creative a platform receives; platforms sharing one go in a single provider request. */
export type PostMediaGroup = "portrait" | "pin" | "landscape" | "story" | "video";

// ───────────────────────────── Leads & estimates ─────────────────────────────

export type LeadStatus = "new" | "estimating" | "needs_review" | "estimate_sent" | "viewed" | "booked" | "won" | "lost" | "spam";

export type LeadTiming = "asap" | "two_weeks" | "flexible" | "researching";

export interface LeadSource {
  /** Tracked link code that brought the visitor, if any. */
  code?: string | null;
  platform?: string | null;
  postId?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  referrer?: string | null;
  embedded?: boolean;
  /** In-app browser family the visitor arrived in: instagram, facebook, tiktok, linkedin. */
  inApp?: string | null;
  /** exact: came through a post's own link. modeled: bio link, matched to the latest post on that platform. */
  confidence?: "exact" | "modeled" | null;
}

export interface LeadAnswer {
  key: string;
  label: string;
  /** Human readable answer as shown to the contractor. */
  display: string;
  value: string | number | boolean;
}

export interface EstimateLineItem {
  id: string;
  name: string;
  description: string;
  quantity: number;
  unitLabel: string;
  /** Cents per unit. */
  unitLowCents: number;
  unitHighCents: number;
  totalLowCents: number;
  totalHighCents: number;
  /** price_book: priced from the contractor's price book. custom: AI or contractor judgement. */
  basis: "price_book" | "custom";
  serviceKey: string | null;
}

export type EstimateStatus = "draft" | "pending_review" | "sent" | "superseded";

/** One good / better / best alternative derived from a grade or material question. */
export interface EstimateTier {
  /** Option value of the question the tier comes from. */
  key: string;
  label: string;
  totalLowCents: number;
  totalHighCents: number;
  /** The option the customer picked on the form. */
  selected: boolean;
}

export interface EstimateFlags {
  /** Request describes a possible safety emergency. */
  emergency: boolean;
  /** Why the estimate was held for review, if it was. */
  reviewReasons: string[];
}

export type BookingKind = "visit" | "job";
export type BookingStatus = "confirmed" | "canceled" | "completed" | "no_show";

// ───────────────────────────── Analytics ─────────────────────────────

export type EventType =
  | "link_click"
  | "form_view"
  | "form_start"
  | "form_step"
  | "photo_upload"
  | "lead_created"
  | "estimate_shown"
  | "estimate_sent"
  | "estimate_viewed"
  | "email_click"
  | "contractor_first_action"
  | "booking_started"
  | "booking_created"
  | "booking_rescheduled"
  | "booking_canceled"
  | "follow_up_sent"
  | "unsubscribed"
  | "job_won"
  | "job_lost";
