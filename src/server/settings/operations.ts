import "server-only";
import { and, eq, gte, lte } from "drizzle-orm";
import { DateTime } from "luxon";
import { z } from "zod";
import { TIMEZONES, WEEKDAYS } from "@/lib/defaults";
import {
  MAX_DISCLAIMER,
  MAX_FOLLOW_UPS,
  MAX_RANGES_PER_DAY,
  MAX_REMINDERS,
  MAX_TIME_OFF,
  MIN_SENDING_HOURS,
  type OperationsUpdate,
  type SlotPreview,
  type SlotPreviewDay,
} from "@/lib/dto/operations";
import type { BookingSettings, BusinessSettings, Weekday } from "@/lib/types";
import { getDb, schema } from "../db/client";
import type { Business } from "../db/schema";
import { notFound } from "../http/errors";
import { generateSlots } from "../booking/slots";

/**
 * Estimate, follow-up and booking settings: what customers are quoted and
 * when they can book. Each section is replaced whole and validated with its
 * cross-field rules; the business row is locked for the read-modify-write so
 * two sections saved at the same moment never overwrite each other.
 */

// ───────────────────────────── Estimate ─────────────────────────────

export const estimateSettingsSchema = z.strictObject({
  mode: z.enum(["auto", "review"], { error: "Choose how estimates are sent." }),
  validDays: z.int({ error: "Choose how long an estimate is valid." }).min(7, { error: "Keep estimates valid for at least 7 days." }).max(120, { error: "Estimates can be valid for 120 days at most." }),
  autoSendMaxCents: z
    .int({ error: "Enter the amount in dollars." })
    .min(10_000, { error: "Enter an amount of at least $100." })
    .max(100_000_000, { error: "That amount is higher than this app accepts." })
    .nullable(),
  priceBookOnly: z.boolean(),
  showTiers: z.boolean(),
  disclaimer: z.string().trim().max(MAX_DISCLAIMER, { error: `Keep the note under ${MAX_DISCLAIMER} characters.` }),
});

// ───────────────────────────── Follow-ups ─────────────────────────────

function ascendingUnique(values: number[], ctx: z.RefinementCtx, path: string): void {
  for (let i = 1; i < values.length; i++) {
    if (values[i] <= values[i - 1]) {
      ctx.addIssue({ code: "custom", message: values[i] === values[i - 1] ? "Each step needs its own time." : "Put the steps in order, soonest first.", path: [path] });
      return;
    }
  }
}

export const followUpSettingsSchema = z
  .strictObject({
    enabled: z.boolean(),
    stepsHours: z
      .array(z.int({ error: "Use whole hours." }).min(1, { error: "A follow-up waits at least an hour." }).max(720, { error: "A follow-up can wait 30 days at most." }))
      .max(MAX_FOLLOW_UPS, { error: `Use ${MAX_FOLLOW_UPS} follow-ups or fewer.` }),
    expiryReminder: z.boolean(),
    quietStart: z.int({ error: "Choose a time." }).min(0, { error: "Choose a time." }).max(23, { error: "Choose a time." }),
    quietEnd: z.int({ error: "Choose a time." }).min(1, { error: "Choose a time." }).max(24, { error: "Choose a time." }),
    reminderHours: z
      .array(z.int({ error: "Use whole hours." }).min(1, { error: "A reminder goes out at least an hour before." }).max(168, { error: "A reminder can go out 7 days before at most." }))
      .max(MAX_REMINDERS, { error: `Use ${MAX_REMINDERS} reminders or fewer.` }),
  })
  .superRefine((s, ctx) => {
    ascendingUnique(s.stepsHours, ctx, "stepsHours");
    if (new Set(s.reminderHours).size !== s.reminderHours.length) ctx.addIssue({ code: "custom", message: "Each reminder needs its own time.", path: ["reminderHours"] });
    if (s.enabled && s.stepsHours.length === 0) ctx.addIssue({ code: "custom", message: "Add at least one follow-up, or switch follow-ups off.", path: ["stepsHours"] });
    if (s.quietEnd - s.quietStart < MIN_SENDING_HOURS) {
      ctx.addIssue({ code: "custom", message: `Leave at least ${MIN_SENDING_HOURS} hours a day for emails to go out.`, path: ["quietEnd"] });
    }
  })
  // Reminders are kept earliest first (furthest from the appointment) whatever order they were added in.
  .transform((s) => ({ ...s, reminderHours: [...s.reminderHours].sort((a, b) => b - a) }));

// ───────────────────────────── Booking ─────────────────────────────

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const MINUTES_PER_DAY = 1440;
const ISO_DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const minutesOf = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
/**
 * A time input can only say midnight as "00:00". As the end of a range it can
 * never follow the start, so it means the midnight that closes the day, the
 * same reading the slot generator uses. "24:00" (from the API) means the same.
 */
const endMinutesOf = (clock: string) => (clock === "24:00" ? MINUTES_PER_DAY : minutesOf(clock) || MINUTES_PER_DAY);

const timeWindow = z.strictObject({
  start: z.string({ error: "Enter a start time." }).regex(CLOCK, { error: "Enter a start time." }),
  end: z.string({ error: "Enter an end time." }).refine((value) => value === "24:00" || CLOCK.test(value), { error: "Enter an end time." }),
});

const dayHours = z.array(timeWindow).max(MAX_RANGES_PER_DAY, { error: `Use ${MAX_RANGES_PER_DAY} time ranges a day or fewer.` });

function isRealDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const isoDay = (what: string) =>
  z
    .string({ error: `Enter the ${what} date.` })
    .regex(ISO_DAY, { error: `Enter the ${what} date.` })
    .refine(isRealDate, { error: "That date does not exist." });

export const bookingSettingsSchema = z
  .strictObject({
    enabled: z.boolean(),
    visitMinutes: z.int({ error: "Choose how long a visit takes." }).min(15, { error: "A visit takes at least 15 minutes." }).max(480, { error: "A visit can take 8 hours at most." }),
    windowMinutes: z.int({ error: "Choose the arrival window." }).min(30, { error: "Use an arrival window of at least 30 minutes." }).max(480, { error: "Use an arrival window of 8 hours or less." }),
    slotStepMinutes: z.int({ error: "Choose how often windows start." }).min(15, { error: "Windows start at least 15 minutes apart." }).max(480, { error: "Choose how often windows start." }),
    capacityPerWindow: z.int({ error: "Enter a whole number." }).min(1, { error: "At least one crew is needed." }).max(20, { error: "Use 20 or fewer." }),
    minNoticeHours: z.int({ error: "Choose the notice you need." }).min(0, { error: "Choose the notice you need." }).max(168, { error: "Notice can be 7 days at most." }),
    maxDaysAhead: z.int({ error: "Choose how far ahead." }).min(1, { error: "Offer at least one day ahead." }).max(90, { error: "Offer up to 90 days ahead." }),
    maxPerDay: z.int({ error: "Enter a whole number." }).min(1, { error: "Allow at least one visit a day." }).max(50, { error: "Use 50 or fewer." }),
    requirePhone: z.boolean(),
    hours: z.strictObject({ mon: dayHours, tue: dayHours, wed: dayHours, thu: dayHours, fri: dayHours, sat: dayHours, sun: dayHours }),
    timeOff: z
      .array(z.strictObject({ from: isoDay("first"), to: isoDay("last"), label: z.string().trim().max(60, { error: "Keep the label under 60 characters." }).optional() }))
      .max(MAX_TIME_OFF, { error: `Keep ${MAX_TIME_OFF} time-off entries or fewer. Remove ones that have passed.` }),
  })
  .superRefine((s, ctx) => {
    if (s.minNoticeHours >= s.maxDaysAhead * 24) {
      ctx.addIssue({ code: "custom", message: "The notice you need is longer than how far ahead customers can book, so no time could ever be offered.", path: ["minNoticeHours"] });
    }
    if (s.enabled && WEEKDAYS.every((day) => s.hours[day].length === 0)) {
      ctx.addIssue({ code: "custom", message: "Open at least one day, or switch online booking off.", path: ["hours"] });
    }
    if (s.slotStepMinutes > s.windowMinutes) {
      ctx.addIssue({ code: "custom", message: "Start windows at least as often as one window lasts, or there are gaps nobody can book.", path: ["slotStepMinutes"] });
    }
    for (const day of WEEKDAYS) {
      const ranges = s.hours[day].map((r, i) => ({ i, start: minutesOf(r.start), end: endMinutesOf(r.end) }));
      for (const r of ranges) {
        if (r.end <= r.start) ctx.addIssue({ code: "custom", message: "The end time must be after the start time.", path: ["hours", day, r.i, "end"] });
        else if (r.end - r.start < s.windowMinutes) {
          ctx.addIssue({ code: "custom", message: "This is shorter than one arrival window, so no visit fits in it.", path: ["hours", day, r.i, "end"] });
        }
      }
      const sorted = ranges.filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);
      for (let k = 1; k < sorted.length; k++) {
        if (sorted[k].start < sorted[k - 1].end) ctx.addIssue({ code: "custom", message: "These hours overlap another range on the same day.", path: ["hours", day, sorted[k].i, "start"] });
      }
    }
    s.timeOff.forEach((t, i) => {
      if (t.from > t.to) ctx.addIssue({ code: "custom", message: "The last day must be on or after the first day.", path: ["timeOff", i, "to"] });
    });
  })
  .transform(
    (s): BookingSettings => ({
      ...s,
      // Ranges are stored in time order so every reader sees the day the same way.
      // "24:00" is stored as "00:00", the one spelling of midnight a time input can show back.
      hours: Object.fromEntries(
        WEEKDAYS.map((d) => [d, [...s.hours[d]].sort((a, b) => a.start.localeCompare(b.start)).map((r) => (r.end === "24:00" ? { start: r.start, end: "00:00" } : r))]),
      ) as Record<Weekday, { start: string; end: string }[]>,
      timeOff: s.timeOff.map((t) => (t.label ? { from: t.from, to: t.to, label: t.label } : { from: t.from, to: t.to })).sort((a, b) => a.from.localeCompare(b.from)),
    }),
  );

export const operationsUpdateSchema = z.discriminatedUnion(
  "section",
  [
    z.strictObject({ section: z.literal("estimate"), data: estimateSettingsSchema }),
    z.strictObject({ section: z.literal("followUps"), data: followUpSettingsSchema }),
    z.strictObject({ section: z.literal("booking"), data: bookingSettingsSchema }),
  ],
  { error: "Choose which settings to save." },
);

/**
 * Replaces one section of the business settings. The row is read and written
 * under a row lock inside one transaction, so a concurrent save of another
 * section (or of another settings page) is applied on top of this one rather
 * than overwritten by a stale copy.
 */
export async function updateOperations(businessId: string, update: OperationsUpdate, now: Date = new Date()): Promise<BusinessSettings> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ settings: schema.businesses.settings, timezone: schema.businesses.timezone }).from(schema.businesses).where(eq(schema.businesses.id, businessId)).for("update");
    if (!row) throw notFound();
    const data = update.section === "booking" ? { ...update.data, timeOff: withoutPastTimeOff(update.data.timeOff, row.timezone, now) } : update.data;
    const settings: BusinessSettings = { ...row.settings, [update.section]: data };
    await tx.update(schema.businesses).set({ settings, updatedAt: new Date() }).where(eq(schema.businesses.id, businessId));
    return settings;
  });
}

/**
 * Time off that ended before today (business-local) no longer affects anyone
 * and only uses up the list; it is dropped when the section is saved.
 */
function withoutPastTimeOff(entries: BookingSettings["timeOff"], timezone: string, now: Date): BookingSettings["timeOff"] {
  const zone = DateTime.fromJSDate(now).setZone(timezone);
  const today = (zone.isValid ? zone : DateTime.fromJSDate(now).setZone("America/New_York")).toISODate();
  return today ? entries.filter((entry) => entry.to >= today) : entries;
}

/** "Times are Eastern time", for hints next to clock settings. */
export function timezoneLabel(timezone: string): string {
  const known = TIMEZONES.find((z) => z.id === timezone);
  return known ? `Times are ${known.label} time` : `Times are in the ${timezone.replace(/_/g, " ")} time zone`;
}

// ───────────────────────────── Slot preview ─────────────────────────────

const DAY_MS = 86_400_000;
const PREVIEW_DAYS = 5;
const PREVIEW_TIMES_PER_DAY = 6;

/**
 * The arrival windows customers would be offered with `settings`, checked
 * against the business's real confirmed bookings. Used before saving, so a
 * mistake (no hours on Saturdays, a window longer than the day) shows up as
 * an empty or odd list instead of as lost bookings.
 */
export async function previewSlots(business: Pick<Business, "id" | "timezone">, settings: BookingSettings, now: Date = new Date()): Promise<SlotPreview> {
  const db = await getDb();
  const from = new Date(now.getTime() - DAY_MS);
  const to = new Date(now.getTime() + (settings.maxDaysAhead + 2) * DAY_MS);
  const busy = await db
    .select({ startsAt: schema.bookings.startsAt, endsAt: schema.bookings.endsAt })
    .from(schema.bookings)
    .where(and(eq(schema.bookings.businessId, business.id), eq(schema.bookings.status, "confirmed"), gte(schema.bookings.endsAt, from), lte(schema.bookings.startsAt, to)));
  const slots = generateSlots({ settings, timezone: business.timezone, now, busy });

  const days: SlotPreviewDay[] = [];
  const openDays = new Set<string>();
  for (const slot of slots) {
    openDays.add(slot.day);
    let group = days.at(-1);
    if (group?.day !== slot.day) {
      if (days.length === PREVIEW_DAYS) continue;
      group = { day: slot.day, dayLabel: slot.dayLabel, times: [] };
      days.push(group);
    }
    if (group.times.length < PREVIEW_TIMES_PER_DAY) group.times.push({ start: slot.start.toISOString(), timeLabel: slot.timeLabel });
  }
  return {
    total: slots.length,
    openDays: openDays.size,
    soonest: slots[0]?.label ?? null,
    days,
    existingBookings: busy.filter((b) => b.endsAt.getTime() > now.getTime()).length,
  };
}
