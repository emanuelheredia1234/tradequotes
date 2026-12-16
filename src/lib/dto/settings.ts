/**
 * Shapes the settings screens (Business, Brand, Reviews and offers, Quote form,
 * Notifications) exchange with PATCH /api/app/settings/profile. Each section is
 * saved on its own; the server answers with the section as stored, which the
 * screen then treats as its new unchanged state.
 */
import type { BrandKit, FontPairId, NotificationSettings, Offer, Review } from "../types";

export type ProfileSection = "business" | "brand" | "reviews" | "offers" | "form" | "notifications";

export interface BusinessSectionData {
  name: string;
  /** As typed, formatted on save; empty when there is none. */
  phone: string;
  /** Address customers reply to. */
  email: string;
  websiteUrl: string;
  addressLine: string;
  city: string;
  /** Two-letter US state or territory code, or empty. */
  region: string;
  postalCode: string;
  timezone: string;
  tradeId: string;
  ownerName: string;
  yearsInBusiness: number | null;
  licenseNumber: string;
  licensed: boolean;
  insured: boolean;
  serviceAreas: string[];
  about: string;
  usps: string[];
  badges: string[];
  freeEstimates: boolean;
  emergencyService: boolean;
}

export type BrandSectionData = BrandKit;

export interface ReviewsSectionData {
  reviews: Review[];
  rating: { value: number; count: number; source: string } | null;
}

export interface OffersSectionData {
  offers: Offer[];
}

/** The quote form options a contractor edits. `requireAddress` is not offered and is kept as stored. */
export interface FormSectionData {
  headline: string;
  subhead: string;
  requirePhone: boolean;
  showGallery: boolean;
  showReviews: boolean;
  thankYou: string;
}

export type NotificationsSectionData = NotificationSettings;

export interface SectionData {
  business: BusinessSectionData;
  brand: BrandSectionData;
  reviews: ReviewsSectionData;
  offers: OffersSectionData;
  form: FormSectionData;
  notifications: NotificationsSectionData;
}

export type ProfilePatch = { [S in ProfileSection]: { section: S; data: SectionData[S] } }[ProfileSection];

export interface ProfileSaveResult<S extends ProfileSection = ProfileSection> {
  section: S;
  data: SectionData[S];
}

/** Limits shared by the forms (as maxLength hints) and the server (as rules). */
export const LIMITS = {
  name: 120,
  phone: 40,
  email: 254,
  website: 300,
  addressLine: 120,
  city: 80,
  ownerName: 40,
  licenseNumber: 40,
  serviceArea: 60,
  serviceAreas: 30,
  about: 1200,
  usp: 80,
  usps: 6,
  badge: 40,
  badges: 8,
  tagline: 80,
  tone: 120,
  reviewAuthor: 60,
  reviewText: 2000,
  reviews: 30,
  offerTitle: 80,
  offerDetails: 300,
  offers: 10,
  headline: 90,
  subhead: 160,
  thankYou: 400,
  notifyEmails: 5,
} as const;

export const FONT_PAIR_IDS: readonly FontPairId[] = ["bold", "impact", "strong", "modern", "friendly", "classic", "editorial"];

/** Where a review was posted. The stored value is the key. */
export const REVIEW_SOURCES: readonly { id: string; label: string }[] = [
  { id: "google", label: "Google" },
  { id: "facebook", label: "Facebook" },
  { id: "yelp", label: "Yelp" },
  { id: "houzz", label: "Houzz" },
  { id: "angi", label: "Angi" },
  { id: "nextdoor", label: "Nextdoor" },
  { id: "thumbtack", label: "Thumbtack" },
  { id: "bbb", label: "BBB" },
  { id: "website", label: "Your website" },
  { id: "manual", label: "Sent to you directly" },
];

export function reviewSourceLabel(id: string): string {
  return REVIEW_SOURCES.find((s) => s.id === id)?.label ?? id;
}

/** US states, DC and territories, for the mailing address. */
export const US_STATES: readonly { code: string; name: string }[] = [
  { code: "AL", name: "Alabama" },
  { code: "AK", name: "Alaska" },
  { code: "AZ", name: "Arizona" },
  { code: "AR", name: "Arkansas" },
  { code: "CA", name: "California" },
  { code: "CO", name: "Colorado" },
  { code: "CT", name: "Connecticut" },
  { code: "DE", name: "Delaware" },
  { code: "DC", name: "District of Columbia" },
  { code: "FL", name: "Florida" },
  { code: "GA", name: "Georgia" },
  { code: "HI", name: "Hawaii" },
  { code: "ID", name: "Idaho" },
  { code: "IL", name: "Illinois" },
  { code: "IN", name: "Indiana" },
  { code: "IA", name: "Iowa" },
  { code: "KS", name: "Kansas" },
  { code: "KY", name: "Kentucky" },
  { code: "LA", name: "Louisiana" },
  { code: "ME", name: "Maine" },
  { code: "MD", name: "Maryland" },
  { code: "MA", name: "Massachusetts" },
  { code: "MI", name: "Michigan" },
  { code: "MN", name: "Minnesota" },
  { code: "MS", name: "Mississippi" },
  { code: "MO", name: "Missouri" },
  { code: "MT", name: "Montana" },
  { code: "NE", name: "Nebraska" },
  { code: "NV", name: "Nevada" },
  { code: "NH", name: "New Hampshire" },
  { code: "NJ", name: "New Jersey" },
  { code: "NM", name: "New Mexico" },
  { code: "NY", name: "New York" },
  { code: "NC", name: "North Carolina" },
  { code: "ND", name: "North Dakota" },
  { code: "OH", name: "Ohio" },
  { code: "OK", name: "Oklahoma" },
  { code: "OR", name: "Oregon" },
  { code: "PA", name: "Pennsylvania" },
  { code: "RI", name: "Rhode Island" },
  { code: "SC", name: "South Carolina" },
  { code: "SD", name: "South Dakota" },
  { code: "TN", name: "Tennessee" },
  { code: "TX", name: "Texas" },
  { code: "UT", name: "Utah" },
  { code: "VT", name: "Vermont" },
  { code: "VA", name: "Virginia" },
  { code: "WA", name: "Washington" },
  { code: "WV", name: "West Virginia" },
  { code: "WI", name: "Wisconsin" },
  { code: "WY", name: "Wyoming" },
  { code: "PR", name: "Puerto Rico" },
  { code: "GU", name: "Guam" },
  { code: "VI", name: "U.S. Virgin Islands" },
  { code: "AS", name: "American Samoa" },
  { code: "MP", name: "Northern Mariana Islands" },
];

/**
 * Badges that state a fact the contractor confirms with a switch elsewhere on
 * the Business page. Such a badge may only be shown while that switch is on.
 */
export const BADGE_REQUIREMENTS: readonly { pattern: RegExp; field: "freeEstimates" | "licensed" | "insured" | "emergencyService"; message: string }[] = [
  { pattern: /\bfree\b/i, field: "freeEstimates", message: 'Turn on "Estimates and estimate visits are free" to use a badge that says free.' },
  { pattern: /\blicen[sc]ed\b/i, field: "licensed", message: 'Turn on "Licensed" to use a badge that says licensed.' },
  { pattern: /\binsured\b/i, field: "insured", message: 'Turn on "Insured" to use a badge that says insured.' },
  { pattern: /\b(24\s?\/\s?7|emergency)\b/i, field: "emergencyService", message: 'Turn on "We take emergency calls" to use a badge about emergencies.' },
];

/** The first unmet requirement of a badge, or null when the switches it relies on are on. */
export function badgeBlocker(badge: string, facts: Pick<BusinessSectionData, "freeEstimates" | "licensed" | "insured" | "emergencyService">): string | null {
  return BADGE_REQUIREMENTS.find((r) => r.pattern.test(badge) && !facts[r.field])?.message ?? null;
}

/**
 * Why a badge may not be advertised where the business is, or null. California's contractor rules forbid
 * advertising "bonded" (the same rule advertisedBadges applies to ads and the quote page).
 */
export function badgeRegionBlocker(badge: string, region: string | null | undefined): string | null {
  return region?.trim().toUpperCase() === "CA" && /bonded/i.test(badge) ? "California does not allow contractors to advertise that they are bonded. Remove this badge." : null;
}

/** Live preview of an ad in the brand being edited. */
export interface BrandPreviewRequest {
  colors: BrandKit["colors"];
  fontPair: FontPairId;
  tagline: string;
  /** Pixel width wanted, capped by the server at 1080. */
  width?: number;
}

/** Headers of the preview response that tell the screen what the ad was built from. */
export const PREVIEW_PHOTO_HEADER = "x-preview-photo";
