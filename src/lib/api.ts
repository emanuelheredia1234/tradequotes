/**
 * Shapes exchanged between the public pages (quote form, estimate, booking)
 * and the server. Plain JSON only: dates are ISO strings.
 */
import type { EstimateTier, LeadAnswer, LeadTiming, Review, ServiceQuestion } from "./types";

/** What the public pages may know about a business. */
export interface PublicBusiness {
  name: string;
  slug: string;
  tradeName: string;
  /** What a homeowner calls this kind of pro, e.g. "roofer". */
  customerNoun: string;
  ownerName: string;
  phone: string | null;
  city: string | null;
  region: string | null;
  logoUrl: string | null;
  colors: { primary: string; accent: string; ink: string; paper: string };
  tagline: string;
  about: string;
  badges: string[];
  rating: { value: number; count: number; source: string } | null;
  reviews: Review[];
  licenseLine: string | null;
  /** Contractor confirmed estimates and estimate visits cost nothing. */
  freeEstimates: boolean;
  emergencyService: boolean;
  /** Thumbnails of recent work for the gallery. */
  photos: { url: string; thumbUrl: string; caption: string }[];
}

export interface PublicService {
  key: string;
  name: string;
  description: string;
  urgent: boolean;
  questions: ServiceQuestion[];
}

export interface QuoteFormConfig {
  business: PublicBusiness;
  services: PublicService[];
  headline: string;
  subhead: string;
  requirePhone: boolean;
  /** Exact sentence shown above the submit button; echoed back and stored with the request. */
  consentText: string;
  /** Contractor's choice to show recent work photos beside the form. */
  showGallery?: boolean;
  /** Contractor's choice to show reviews beside the form. */
  showReviews?: boolean;
  /** Customers can pick a visit time right after submitting. */
  bookingEnabled?: boolean;
}

export interface LeadSubmission {
  slug: string;
  /** Null when the customer chose "something else". */
  serviceKey: string | null;
  /** Their own words for the job when no listed service fits. */
  customService?: string;
  answers: Record<string, string | number | boolean>;
  description: string;
  timing: LeadTiming;
  postalCode: string;
  name: string;
  email: string;
  phone?: string;
  photoIds: string[];
  draftKey?: string;
  src?: string;
  utm?: { source?: string; medium?: string; campaign?: string; content?: string };
  referrer?: string;
  visitorId?: string;
  consentText: string;
  /** Honeypot: real people leave it empty. */
  website?: string;
  /** Milliseconds between opening the form and submitting it. */
  elapsedMs: number;
}

export interface LeadSubmissionResult {
  /** Path of the estimate page for this request. */
  estimatePath: string;
}

export interface SlotDto {
  /** ISO start instant; send this back to book. */
  start: string;
  end: string;
  /** yyyy-mm-dd in the business time zone. */
  day: string;
  dayLabel: string;
  timeLabel: string;
  label: string;
}

export interface EstimateDto {
  lowCents: number;
  highCents: number;
  /** True when the range is too wide to be more than a ballpark. */
  ballpark: boolean;
  summary: string;
  basedOn: LeadAnswer[];
  assumptions: string[];
  included: string[];
  canChange: string[];
  timeline: string;
  /** ISO date. */
  validUntil: string | null;
  validUntilLabel: string | null;
  tiers: EstimateTier[];
  selectedTier: string | null;
  disclaimer: string;
}

export interface BookingDto {
  /** ISO instants. */
  start: string;
  end: string;
  whenLabel: string;
  address: string;
  status: "confirmed" | "canceled" | "completed" | "no_show";
  /** Path of the reschedule / cancel page. */
  managePath: string;
  googleCalendarUrl: string;
}

export interface EstimateView {
  /**
   * estimating: still being prepared (poll again).
   * ready: the estimate is shown.
   * review: the business will send the exact estimate; booking is still possible.
   */
  status: "estimating" | "ready" | "review";
  business: PublicBusiness;
  customerFirstName: string;
  serviceName: string;
  emergency: boolean;
  estimate: EstimateDto | null;
  booking: {
    enabled: boolean;
    /** "Free on-site visit" or "Service appointment". */
    label: string;
    visitMinutes: number;
    requirePhone: boolean;
    existing: BookingDto | null;
    /** Soonest openings shown as one-tap choices. */
    quick: SlotDto[];
  };
  /** Customer's contact details, to pre-fill the booking form. */
  contact: { phone: string; postalCode: string };
  photoCount: number;
}

export interface SlotsResponse {
  days: { day: string; dayLabel: string; slots: SlotDto[] }[];
  timezoneLabel: string;
}

export interface BookingRequest {
  start: string;
  address: string;
  phone?: string;
  note?: string;
}
