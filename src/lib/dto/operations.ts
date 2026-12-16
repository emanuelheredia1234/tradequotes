/**
 * Shapes and wording for the estimate, follow-up and booking settings
 * screens. Plain JSON: dates are ISO strings and every label that depends on
 * the business time zone is formatted on the server.
 */
import { defaultSettings } from "../defaults";
import type { BookingSettings, EstimateSettings, FollowUpSettings } from "../types";

export type OperationsUpdate =
  | { section: "estimate"; data: EstimateSettings }
  | { section: "followUps"; data: FollowUpSettings }
  | { section: "booking"; data: BookingSettings };

export type OperationsSection = OperationsUpdate["section"];

export const MAX_FOLLOW_UPS = 4;
export const MAX_REMINDERS = 3;
export const MIN_SENDING_HOURS = 4;
export const MAX_TIME_OFF = 40;
export const MAX_RANGES_PER_DAY = 4;
export const MAX_DISCLAIMER = 600;

/** The follow-up timing the research supports: a few hours, then a day, three days and a week. */
export const RECOMMENDED_FOLLOW_UPS: readonly number[] = defaultSettings().followUps.stepsHours;
export const RECOMMENDED_REMINDERS: readonly number[] = defaultSettings().followUps.reminderHours;

/** Follow-up delays offered as chips, in hours. */
export const FOLLOW_UP_CHOICES: readonly number[] = [1, 3, 6, 12, 24, 48, 72, 120, 168, 240, 336];
/** Appointment reminder lead times offered, in hours. */
export const REMINDER_CHOICES: readonly number[] = [1, 2, 3, 6, 12, 24, 48];
export const VALID_DAY_CHOICES: readonly number[] = [7, 14, 30, 45, 60, 90];

export const VISIT_MINUTE_CHOICES: readonly number[] = [15, 30, 45, 60, 90, 120, 180, 240];
export const WINDOW_MINUTE_CHOICES: readonly number[] = [30, 60, 90, 120, 180, 240];
export const STEP_MINUTE_CHOICES: readonly number[] = [30, 60, 90, 120, 180, 240];
export const NOTICE_HOUR_CHOICES: readonly number[] = [0, 1, 2, 3, 4, 6, 12, 24, 48];
export const DAYS_AHEAD_CHOICES: readonly number[] = [3, 7, 14, 21, 30, 45, 60];

/** 3 → "3 hours", 24 → "1 day", 168 → "7 days". */
export function formatDelay(hours: number): string {
  if (hours >= 24 && hours % 24 === 0) {
    const days = hours / 24;
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/** 45 → "45 minutes", 120 → "2 hours", 90 → "1½ hours". */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  if (Number.isInteger(hours)) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  if (minutes % 30 === 0) return `${Math.floor(hours)}½ hours`;
  return `${minutes} minutes`;
}

/** 0 → "midnight", 8 → "8 am", 12 → "noon", 20 → "8 pm", 24 → "midnight". */
export function formatHourOfDay(hour: number): string {
  if (hour === 0 || hour === 24) return "midnight";
  if (hour === 12) return "noon";
  return hour < 12 ? `${hour} am` : `${hour - 12} pm`;
}

/** "09:00" → "9 am", "13:30" → "1:30 pm". */
export function formatClockText(value: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return value;
  const hour = Number(match[1]);
  const minute = match[2];
  if (minute === "00") return formatHourOfDay(hour);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${minute} ${hour < 12 ? "am" : "pm"}`;
}

export interface SlotPreviewDay {
  day: string;
  dayLabel: string;
  times: { start: string; timeLabel: string }[];
}

export interface SlotPreview {
  /** Open arrival windows within the booking horizon. */
  total: number;
  /** Days that have at least one open window. */
  openDays: number;
  /** "Tue, Jan 5 · 9–11 am", or null when nothing is open. */
  soonest: string | null;
  /** The first few days with openings, for the list. */
  days: SlotPreviewDay[];
  /** Confirmed visits already taking up time in the period. */
  existingBookings: number;
}
