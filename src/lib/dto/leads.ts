/**
 * Shapes the leads screens exchange with the server. Plain JSON: dates are ISO
 * strings, and every label that depends on the business time zone is formatted
 * on the server so the browser's own clock never shows a wrong day.
 */
import type { EstimateStatus, EstimateTier, LeadStatus, LeadTiming } from "../types";
import type { Tone } from "../labels";

// ───────────────────────────── List ─────────────────────────────

export type LeadTab = "needs_you" | "open" | "booked" | "won" | "lost" | "all";

export const LEAD_TABS: readonly { key: LeadTab; label: string; empty: { title: string; body: string } }[] = [
  {
    key: "needs_you",
    label: "Needs you",
    empty: { title: "You are all caught up", body: "New requests and estimates waiting for your review show up here." },
  },
  {
    key: "open",
    label: "Open",
    empty: { title: "No open estimates", body: "Requests whose estimate is being prepared, has been sent or was opened by the customer show up here." },
  },
  {
    key: "booked",
    label: "Booked",
    empty: { title: "No visits booked yet", body: "When a customer picks a time from their estimate, the request moves here." },
  },
  { key: "won", label: "Won", empty: { title: "No won jobs yet", body: "Mark a request as won when the customer says yes, and it shows up here with the job value." } },
  { key: "lost", label: "Lost", empty: { title: "Nothing marked as lost", body: "Requests you mark as lost show up here, with the reason you gave." } },
  { key: "all", label: "All", empty: { title: "No quote requests yet", body: "Every request from your quote page shows up here as soon as it is sent." } },
];

export const LEADS_PER_PAGE = 25;

export interface LeadListRow {
  id: string;
  name: string;
  serviceName: string;
  status: LeadStatus;
  /** The contractor has not opened this request yet. */
  unopened: boolean;
  emergency: boolean;
  timing: LeadTiming;
  sourceLabel: string;
  createdAt: string;
  /** "2 hours ago", computed when the page was rendered. */
  ago: string;
  /** Unopened for longer than a quick reply allows, and recent enough that a fast call still matters. */
  overdue: boolean;
  /** Current estimate range; null while none exists or when it has no price. */
  range: { lowCents: number; highCents: number } | null;
  /** Booked appointment, e.g. "Tue, Jan 5 · arrives 9–11 am". */
  bookedLabel: string | null;
  wonValueCents: number | null;
}

export interface LeadListPage {
  tab: LeadTab;
  q: string;
  /** Only requests marked as not real (under "All"). */
  spam: boolean;
  page: number;
  pageCount: number;
  total: number;
  counts: Record<LeadTab, number>;
  spamCount: number;
  rows: LeadListRow[];
}

// ───────────────────────────── Request ─────────────────────────────

export interface EstimateLine {
  id: string;
  name: string;
  description: string;
  quantity: number;
  unitLabel: string;
  unitLowCents: number;
  unitHighCents: number;
  totalLowCents: number;
  totalHighCents: number;
  basis: "price_book" | "custom";
}

export interface LeadEstimate {
  id: string;
  version: number;
  status: EstimateStatus;
  source: "ai" | "rules" | "manual";
  lowCents: number;
  highCents: number;
  /** Shown to the customer as a rough figure (low confidence or a very wide range). */
  ballpark: boolean;
  lineItems: EstimateLine[];
  tiers: EstimateTier[];
  summary: string;
  included: string[];
  canChange: string[];
  assumptions: string[];
  timeline: string;
  /** Business-local date, yyyy-mm-dd. */
  validUntil: string | null;
  validUntilLabel: string | null;
  reviewReasons: string[];
  sentLabel: string | null;
  firstViewedLabel: string | null;
  viewCount: number;
}

export interface BookingSummaryData {
  kindLabel: string;
  whenLabel: string;
  address: string;
  mapsUrl: string | null;
  phone: string | null;
  phoneHref: string | null;
  note: string;
}

export interface ActivityEmail {
  id: string;
  subject: string;
  to: string;
  statusLabel: string;
  statusTone: Tone;
  /** Why it was not delivered, in plain words. */
  note: string | null;
}

export interface ActivityItem {
  key: string;
  at: string;
  atLabel: string;
  title: string;
  detail: string | null;
  email: ActivityEmail | null;
}

export interface FollowUpState {
  /** Next queued follow-up email, if the sequence is still running. */
  next: { atLabel: string; stepLabel: string } | null;
  queued: number;
  stoppedReason: string | null;
}

export interface LeadDetail {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  phoneHref: string | null;
  status: LeadStatus;
  emergency: boolean;
  serviceName: string;
  answers: { label: string; display: string }[];
  description: string;
  timingLabel: string;
  postalCode: string | null;
  address: string | null;
  mapsUrl: string | null;
  sourceLabel: string;
  sourceDetail: string | null;
  receivedLabel: string;
  receivedAgo: string;
  photos: { id: string; url: string; thumbUrl: string }[];
  /** The customer's estimate page; the owner sees it without being counted as a view. */
  estimatePath: string;
  estimate: LeadEstimate | null;
  /** An estimate is being prepared in the background. */
  estimating: boolean;
  /** "auto": a recalculated estimate may be emailed at once. */
  estimateMode: "auto" | "review";
  booking: BookingSummaryData | null;
  wonValueCents: number | null;
  lostReason: string | null;
  notes: string;
  followUps: FollowUpState;
  activity: ActivityItem[];
  /** Today in the business time zone, yyyy-mm-dd: the earliest valid-until date the editor accepts. */
  today: string;
  /** Default validity for a new estimate, yyyy-mm-dd. */
  defaultValidUntil: string;
}

/** What the request page polls while an estimate is being recalculated. */
export interface LeadPollState {
  status: LeadStatus;
  estimating: boolean;
  estimateVersion: number | null;
}

export interface EmailPreview {
  id: string;
  subject: string;
  to: string;
  html: string;
}

// ───────────────────────────── Editing ─────────────────────────────

export const ESTIMATE_LIMITS = {
  lineItems: 40,
  name: 120,
  description: 300,
  unitLabel: 40,
  quantity: 1_000_000,
  unitDollars: 10_000_000,
  summary: 1_200,
  listItems: 12,
  listItem: 200,
  timeline: 300,
  /** Highest total an estimate may reach; the database stores cents in 32-bit integers. */
  totalCents: 2_000_000_000,
  validDaysMax: 365,
} as const;

export interface EstimateLineInput {
  /** Id of the line being edited; absent for a new line. */
  id?: string;
  name: string;
  description: string;
  /** Up to three decimals; more are rounded. */
  quantity: number;
  unitLabel: string;
  unitLowDollars: number;
  unitHighDollars: number;
}

export interface EstimateInput {
  lineItems: EstimateLineInput[];
  summary: string;
  included: string[];
  canChange: string[];
  assumptions: string[];
  timeline: string;
  /** Business-local date, yyyy-mm-dd. */
  validUntil: string;
}

/**
 * Cents for one edited line. Shared by the server, which stores the result,
 * and the editor, which previews it, so both always agree on the figure.
 */
export function lineCents(line: Pick<EstimateLineInput, "quantity" | "unitLowDollars" | "unitHighDollars">): {
  quantity: number;
  unitLowCents: number;
  unitHighCents: number;
  totalLowCents: number;
  totalHighCents: number;
} {
  // Everything is scaled to whole numbers first: 0.29 x 50 cents in floating point is 14.4999…, which would round to 14 instead of 15.
  const thousandths = scaled(line.quantity, 3);
  const unitLowCents = scaled(line.unitLowDollars, 2);
  const unitHighCents = scaled(line.unitHighDollars, 2);
  return {
    quantity: thousandths / 1000,
    unitLowCents,
    unitHighCents,
    totalLowCents: roundThousandths(thousandths * unitLowCents),
    totalHighCents: roundThousandths(thousandths * unitHighCents),
  };
}

/** A whole number of thousandths of a cent to whole cents, half up, without the inexact n / 1000. */
const roundThousandths = (n: number): number => Math.floor((n + 500) / 1000);

/**
 * `value` times 10^digits, rounded half up as the number reads in decimal:
 * 1.005 dollars is 101 cents, although 1.005 * 100 is 100.4999… in binary.
 */
export function scaled(value: number, digits: number): number {
  const text = String(value);
  // Exponent notation only appears for tiny or huge values, where the binary error cannot change the rounding.
  if (/e/i.test(text)) return Math.round(value * 10 ** digits);
  return Math.round(Number(`${text}e${digits}`));
}

/** Longest private note, in characters. */
export const NOTES_MAX = 5_000;

export type OutcomeInput =
  | { kind: "won"; valueDollars: number }
  | { kind: "lost"; reason: LostReason; note?: string }
  | { kind: "spam" }
  | { kind: "reopen" };

export const LOST_REASONS = [
  "Went with another contractor",
  "Price was too high",
  "Decided not to do the project",
  "Could not reach them",
  "Timing did not work",
  "Other",
] as const;

export type LostReason = (typeof LOST_REASONS)[number];
