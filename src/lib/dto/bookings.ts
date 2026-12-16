/**
 * Shapes the Jobs screens exchange with the server. Plain JSON: instants are
 * ISO strings, and every day or clock label is formatted on the server in the
 * business time zone, so the viewer's own clock never shows a wrong day.
 */
import type { BookingKind, BookingStatus } from "../types";

/** What an appointment is, in the contractor's words. */
export const KIND_LABELS: Record<BookingKind, string> = { visit: "Estimate visit", job: "Job start" };

export const BOOKING_LIMITS = {
  address: 240,
  phone: 40,
  note: 1000,
  reason: 500,
  /** Shortest and longest appointment the contractor can type in by hand. */
  minMinutes: 15,
  maxMinutes: 12 * 60,
  /** Furthest ahead a hand-entered appointment may start. */
  maxDaysAhead: 366,
} as const;

/** Lengths offered for an appointment at a time the contractor types in. */
export const CUSTOM_LENGTHS: readonly { minutes: number; label: string }[] = [
  { minutes: 30, label: "30 minutes" },
  { minutes: 60, label: "1 hour" },
  { minutes: 90, label: "1 hour 30 minutes" },
  { minutes: 120, label: "2 hours" },
  { minutes: 180, label: "3 hours" },
  { minutes: 240, label: "4 hours" },
  { minutes: 480, label: "All day (8 hours)" },
];

export interface Appointment {
  id: string;
  leadId: string;
  kind: BookingKind;
  status: BookingStatus;
  /** ISO instants. */
  start: string;
  end: string;
  /** Local date of the start, yyyy-mm-dd. */
  day: string;
  /** "Thu, Dec 17" */
  dayLabel: string;
  /** "8–10 am" */
  timeLabel: string;
  customerName: string;
  serviceName: string;
  /** Current estimate range; null while there is none with a price. */
  range: { lowCents: number; highCents: number } | null;
  address: string;
  mapsUrl: string | null;
  /** Formatted for reading, e.g. "(512) 555-0142". */
  phone: string | null;
  phoneHref: string | null;
  note: string;
  cancelReason: string | null;
  /** The appointment's day has come, so it can be marked done or as a no-show. */
  started: boolean;
  /** The appointment's day is over: it is marked, not canceled (a cancel would email the customer about a past date). */
  passed: boolean;
}

export type AgendaGroupKey = "today" | "tomorrow" | "week" | "later";

export const AGENDA_GROUP_LABELS: Record<AgendaGroupKey, string> = { today: "Today", tomorrow: "Tomorrow", week: "This week", later: "Later" };

export interface AgendaGroup {
  key: AgendaGroupKey;
  label: string;
  items: Appointment[];
}

export interface JobsOverview {
  todayCount: number;
  /** Today through Sunday. */
  weekCount: number;
  bookingEnabled: boolean;
  /** Soonest window a customer can book, e.g. "Thu, Dec 17 · 8–10 am". */
  nextOpenLabel: string | null;
  /** Booking is on but nothing can be booked in the next 48 hours. */
  noOpenSoon: boolean;
  /** Past appointments still waiting to be marked done or as a no-show. */
  unmarkedCount: number;
  timezoneLabel: string;
}

export interface WeekDay {
  day: string;
  /** "Mon" */
  weekday: string;
  /** "Dec 14" */
  dateLabel: string;
  isToday: boolean;
  items: Appointment[];
}

export interface WeekView {
  /** Monday of the week, yyyy-mm-dd. */
  start: string;
  /** "Dec 14 – 20, 2026" */
  label: string;
  previous: string;
  next: string;
  isCurrent: boolean;
  days: WeekDay[];
}

/** An open request the contractor can book a time for. */
export interface BookableLead {
  id: string;
  name: string;
  serviceName: string;
  kindLabel: string;
  /** Street address on file, or empty when the customer only gave a ZIP code. */
  address: string;
  postalCode: string | null;
  phone: string;
  /** "Received Sat, Dec 12 at 9:40 am" */
  receivedLabel: string;
}

/** What the booking form needs to know about the business. */
export interface BookingFormContext {
  /** Online booking is on, so open windows can be offered. */
  bookingEnabled: boolean;
  requirePhone: boolean;
  /** "Times are Eastern time" */
  timezoneLabel: string;
  /** Today in the business time zone, yyyy-mm-dd: the earliest day a time can be typed in for. */
  today: string;
}

/** What the lead page needs to show and change its appointment. */
export interface LeadAppointment {
  appointment: Appointment | null;
  /** Set when the request is open and has no confirmed appointment. */
  bookable: BookableLead | null;
  context: BookingFormContext;
}

export interface CalendarLinks {
  /** https address for Google Calendar and Outlook. */
  url: string;
  /** webcal address that opens the subscribe prompt on iPhone, iPad and Mac. */
  webcalUrl: string;
}

// ───────────────────────────── Requests ─────────────────────────────

export type BookingTime = { type: "slot"; start: string } | { type: "custom"; date: string; time: string; minutes: number };

export interface CreateBookingRequest {
  leadId: string;
  time: BookingTime;
  address: string;
  phone?: string;
  note?: string;
  /** The contractor saw the overlap warning and wants the time anyway. */
  allowOverlap?: boolean;
}

export interface Overlap {
  customerName: string;
  whenLabel: string;
}

export type CreateBookingResult = { status: "booked"; appointment: Appointment } | { status: "overlap"; overlaps: Overlap[] };

export type BookingAction = { action: "complete" } | { action: "no_show" } | { action: "undo" } | { action: "reschedule"; start: string } | { action: "cancel"; reason?: string };

export interface BookingActionResult {
  appointment: Appointment;
  /** False when the appointment was already in the asked-for state (canceled twice, marked done twice). */
  changed: boolean;
}
