/**
 * Shapes of the overview screen. Plain JSON: every label that depends on the
 * business time zone is formatted on the server.
 */

export const OVERVIEW_RANGES = [7, 30, 90] as const;
export type OverviewRange = (typeof OVERVIEW_RANGES)[number];

export function parseRange(value: string | string[] | undefined): OverviewRange {
  const n = Number(Array.isArray(value) ? value[0] : value);
  return (OVERVIEW_RANGES as readonly number[]).includes(n) ? (n as OverviewRange) : 30;
}

export interface WaitingLead {
  id: string;
  name: string;
  serviceName: string;
  /** "12 min", "3 hours", "2 days". */
  waited: string;
  /** Waiting longer than a quick reply allows. */
  overdue: boolean;
  emergency: boolean;
}

export interface Appointment {
  id: string;
  leadId: string;
  name: string;
  serviceName: string;
  /** "Free on-site visit" or "Service appointment". */
  kindLabel: string;
  day: "today" | "tomorrow";
  /** "9–11 am", in the business time zone. */
  timeLabel: string;
  /** Town or street, when the customer gave one. */
  place: string;
}

export type NeedsYou = {
  review: WaitingLead[];
  reviewCount: number;
  unopened: WaitingLead[];
  unopenedCount: number;
  appointments: Appointment[];
  /** The business has never had a request. */
  noRequestsEver: boolean;
};

export interface FunnelStep {
  key: "clicks" | "visits" | "requests" | "sent" | "opened" | "booked" | "won";
  label: string;
  value: number;
  /** Share of the step before that reached this one, 0 to 1; null for the first step or when the one before is empty. */
  rate: number | null;
}

export interface ChartDay {
  date: string;
  /** "Dec 16". */
  label: string;
  requests: number;
  bookings: number;
}

export interface SourceRow {
  platform: string;
  label: string;
  clicks: number;
  requests: number;
  /** Requests through a post's own link. */
  exact: number;
  /** Requests through a profile link, matched to the latest post there. */
  modeled: number;
  booked: number;
  won: number;
}

export interface TopPost {
  postId: string;
  creativeId: string;
  thumbUrl: string | null;
  headline: string;
  platforms: string[];
  /** "Dec 9", or null when not published yet. */
  publishedLabel: string | null;
  clicks: number;
  requests: number;
  exact: number;
  modeled: number;
  booked: number;
}

export type Performance = {
  days: OverviewRange;
  /** "Nov 17 – Dec 16". */
  rangeLabel: string;
  steps: FunnelStep[];
  wonValueCents: number;
  /** "under a minute", "18 min"; null without samples. */
  estimateSpeed: string | null;
  estimateSamples: number;
  replySpeed: string | null;
  replySamples: number;
  chart: ChartDay[];
  sources: SourceRow[];
  topPosts: TopPost[];
  /** Nothing at all happened in the range. */
  empty: boolean;
};
