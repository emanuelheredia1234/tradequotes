import "server-only";
import { IANAZone } from "luxon";
import { defaultSettings } from "@/lib/defaults";
import { formatWindow } from "@/lib/format";
import type { BookingSettings, Weekday } from "@/lib/types";

/**
 * Arrival-window availability. Pure functions: callers load the confirmed
 * bookings and pass them in as `busy`, so the same code answers "what can I
 * show?" and "is this still free?" inside the booking transaction.
 *
 * Opening hours are wall-clock times in the business time zone. Every window
 * is therefore built from a local reading ("Tuesday 09:00") and only then
 * turned into an instant, which keeps a 9 am window at 9 am on both sides of
 * a daylight-saving change.
 *
 * `settings.enabled` is not consulted here: whether booking is switched on is
 * the caller's decision, availability is this module's.
 */

export interface Slot {
  start: Date;
  end: Date;
  /** Local date of the start, yyyy-mm-dd in the business time zone. */
  day: string;
  /** "Tue, Jan 5 · 9–11 am" */
  label: string;
  dayLabel: string;
  timeLabel: string;
}

export interface Busy {
  startsAt: Date;
  endsAt: Date;
}

export interface SlotInput {
  settings: BookingSettings;
  /** IANA zone of the business; an unknown zone is read as US Eastern. */
  timezone: string;
  now: Date;
  /** Confirmed bookings around the period, in any order. */
  busy: Busy[];
  /** Overrides `settings.maxDaysAhead`: the last day offered is today plus this many days. */
  days?: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MINUTES_PER_DAY = 1440;

const FALLBACK_TIMEZONE = "America/New_York";
// Bounds on stored settings so a corrupt value cannot make one request generate millions of windows.
const MAX_HORIZON_DAYS = 366;
const MIN_STEP_MINUTES = 5;
const DEFAULT_QUICK_PICKS = 3;
const MAX_QUICK_PICKS_PER_DAY = 2;

const WEEKDAY_BY_UTC_INDEX: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Minutes after local midnight; `end` may be 1440 for a window that closes at midnight. */
interface MinuteRange {
  start: number;
  end: number;
}

interface DayRange {
  from: string;
  to: string;
}

interface Interval {
  startMs: number;
  endMs: number;
}

interface OpenWindow extends Interval {
  day: string;
}

/** Everything needed to answer availability questions, with the settings already made safe. */
interface Context {
  zone: IANAZone;
  nowMs: number;
  /** Local days are numbered by whole days since 1970-01-01 on the business's own calendar. */
  today: number;
  lastDay: number;
  earliestStartMs: number;
  windowMinutes: number;
  stepMinutes: number;
  capacity: number;
  maxPerDay: number;
  hours: Record<Weekday, MinuteRange[]>;
  timeOff: DayRange[];
  busy: Interval[];
  bookedPerDay: Map<number, number>;
}

// ───────────────────────────── Reading stored settings ─────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function minuteOfDay(value: unknown): number | null {
  const match = typeof value === "string" ? CLOCK.exec(value) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function parseRange(value: unknown): MinuteRange | null {
  if (!isRecord(value)) return null;
  const start = minuteOfDay(value.start);
  const end = value.end === "24:00" ? MINUTES_PER_DAY : minuteOfDay(value.end);
  if (start === null || end === null) return null;
  // A time input can only say midnight as "00:00". As an end it can never follow a start,
  // so it is read as the midnight that closes the day rather than as a mistake.
  const closing = end === 0 ? MINUTES_PER_DAY : end;
  return closing > start ? { start, end: closing } : null;
}

function parseHours(value: unknown): Record<Weekday, MinuteRange[]> {
  const byDay = isRecord(value) ? value : {};
  const rangesFor = (weekday: Weekday): MinuteRange[] => {
    const windows = byDay[weekday];
    return Array.isArray(windows) ? windows.map(parseRange).filter((range) => range !== null) : [];
  };
  return { mon: rangesFor("mon"), tue: rangesFor("tue"), wed: rangesFor("wed"), thu: rangesFor("thu"), fri: rangesFor("fri"), sat: rangesFor("sat"), sun: rangesFor("sun") };
}

function parseTimeOff(value: unknown): DayRange[] {
  if (!Array.isArray(value)) return [];
  const ranges: DayRange[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const { from, to } = entry;
    if (typeof from !== "string" || typeof to !== "string" || !ISO_DAY.test(from) || !ISO_DAY.test(to)) continue;
    // Dates typed in the wrong order still mean "away between these two days";
    // offering a visit while the contractor is away is the costlier mistake.
    ranges.push(from <= to ? { from, to } : { from: to, to: from });
  }
  return ranges;
}

function resolveZone(timezone: unknown): IANAZone {
  const name = typeof timezone === "string" && IANAZone.isValidZone(timezone) ? timezone : FALLBACK_TIMEZONE;
  return IANAZone.create(name);
}

function parseBusy(value: unknown): Interval[] {
  if (!Array.isArray(value)) return [];
  const intervals: Interval[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || !(entry.startsAt instanceof Date) || !(entry.endsAt instanceof Date)) continue;
    const startMs = entry.startsAt.getTime();
    const endMs = entry.endsAt.getTime();
    if (endMs > startMs) intervals.push({ startMs, endMs });
  }
  return intervals;
}

/**
 * Settings live in a jsonb column and may predate a field or carry a bad
 * value. A missing or non-numeric number reads as the default a new business
 * starts with; numbers that are present are clamped to a workable range.
 */
function prepare(input: SlotInput): Context | null {
  const nowMs = input.now instanceof Date ? input.now.getTime() : Number.NaN;
  if (!Number.isFinite(nowMs)) return null;

  const raw: { [K in keyof BookingSettings]?: unknown } = isRecord(input.settings) ? input.settings : {};
  const defaults = defaultSettings().booking;
  const zone = resolveZone(input.timezone);

  const storedWindow = finiteOr(raw.windowMinutes, defaults.windowMinutes);
  const windowMinutes = clamp(Math.floor(storedWindow >= 1 ? storedWindow : defaults.windowMinutes), 1, MINUTES_PER_DAY);
  const storedStep = finiteOr(raw.slotStepMinutes, windowMinutes);
  // Without a usable step, windows are laid end to end. The floor on the step also guarantees the loop advances.
  const stepMinutes = clamp(Math.floor(storedStep >= 1 ? storedStep : windowMinutes), MIN_STEP_MINUTES, MINUTES_PER_DAY);
  const horizonDays = clamp(Math.floor(finiteOr(input.days, finiteOr(raw.maxDaysAhead, defaults.maxDaysAhead))), 0, MAX_HORIZON_DAYS);
  const noticeHours = Math.max(0, finiteOr(raw.minNoticeHours, defaults.minNoticeHours));

  const busy = parseBusy(input.busy);
  const bookedPerDay = new Map<number, number>();
  for (const booking of busy) {
    const day = dayNumberAt(zone, booking.startMs);
    bookedPerDay.set(day, (bookedPerDay.get(day) ?? 0) + 1);
  }

  const today = dayNumberAt(zone, nowMs);
  return {
    zone,
    nowMs,
    today,
    lastDay: today + horizonDays,
    earliestStartMs: nowMs + noticeHours * HOUR_MS,
    windowMinutes,
    stepMinutes,
    capacity: Math.max(0, Math.floor(finiteOr(raw.capacityPerWindow, defaults.capacityPerWindow))),
    maxPerDay: Math.max(0, Math.floor(finiteOr(raw.maxPerDay, defaults.maxPerDay))),
    hours: parseHours(raw.hours),
    timeOff: parseTimeOff(raw.timeOff),
    busy,
    bookedPerDay,
  };
}

// ───────────────────────────── Wall-clock arithmetic ─────────────────────────────
//
// A "wall" value is a local reading written as if it were UTC: 09:00 on
// 2027-01-05 is Date.UTC(2027, 0, 5, 9) whatever the zone. Calendar steps
// (next day, 120 minutes later on the clock) are then plain arithmetic, and
// the zone is applied once, when a reading is turned into an instant.

function dayNumberAt(zone: IANAZone, instantMs: number): number {
  return Math.floor((instantMs + zone.offset(instantMs) * MINUTE_MS) / DAY_MS);
}

/**
 * The instant at which local clocks show `wallMs`.
 *
 * Twice a year that is not one-to-one. A reading inside the autumn repeated
 * hour happens twice; the first pass is used, so the window is offered once
 * and the hour before it keeps its normal length. A reading inside the spring
 * gap never happens; `exists` is false and the instant is where a clock that
 * was not put forward would be, which keeps a window that ends in the gap its
 * real length.
 */
function instantOf(zone: IANAZone, wallMs: number): { instantMs: number; exists: boolean } {
  // Offsets a day either side bracket any change near this reading.
  const before = zone.offset(wallMs - DAY_MS);
  const after = zone.offset(wallMs + DAY_MS);
  const shows = (offset: number) => zone.offset(wallMs - offset * MINUTE_MS) === offset;
  // The larger offset gives the earlier instant, so it is tried first.
  const offset = [Math.max(before, after), Math.min(before, after)].find(shows);
  if (offset === undefined) return { instantMs: wallMs - before * MINUTE_MS, exists: false };
  return { instantMs: wallMs - offset * MINUTE_MS, exists: true };
}

// ───────────────────────────── Availability ─────────────────────────────

function overlapping(busy: Interval[], startMs: number, endMs: number): number {
  let count = 0;
  // Half-open intervals: a booking that ends at 11:00 does not occupy the 11:00 window.
  for (const booking of busy) if (booking.startMs < endMs && booking.endMs > startMs) count++;
  return count;
}

/** Bookable windows that start on one local day, soonest first. */
function windowsOn(ctx: Context, dayNumber: number): OpenWindow[] {
  const wallMidnight = dayNumber * DAY_MS;
  const date = new Date(wallMidnight);
  const day = date.toISOString().slice(0, 10);
  if (ctx.timeOff.some((range) => day >= range.from && day <= range.to)) return [];
  if ((ctx.bookedPerDay.get(dayNumber) ?? 0) >= ctx.maxPerDay) return [];

  // Keyed by start so opening hours that overlap each other do not offer the same window twice.
  const open = new Map<number, OpenWindow>();
  for (const range of ctx.hours[WEEKDAY_BY_UTC_INDEX[date.getUTCDay()]]) {
    for (let minute = range.start; minute + ctx.windowMinutes <= range.end; minute += ctx.stepMinutes) {
      const start = instantOf(ctx.zone, wallMidnight + minute * MINUTE_MS);
      if (!start.exists || start.instantMs < ctx.earliestStartMs) continue;
      const endMs = instantOf(ctx.zone, wallMidnight + (minute + ctx.windowMinutes) * MINUTE_MS).instantMs;
      if (overlapping(ctx.busy, start.instantMs, endMs) >= ctx.capacity) continue;
      open.set(start.instantMs, { startMs: start.instantMs, endMs, day });
    }
  }
  return [...open.values()].sort((a, b) => a.startMs - b.startMs);
}

function* openWindows(ctx: Context): Generator<OpenWindow, void, undefined> {
  for (let day = ctx.today; day <= ctx.lastDay; day++) yield* windowsOn(ctx, day);
}

function toSlot(window: OpenWindow, timeZone: string): Slot {
  const start = new Date(window.startMs);
  const end = new Date(window.endMs);
  const text = formatWindow(start, end, timeZone);
  return { start, end, day: window.day, label: text.full, dayLabel: text.day, timeLabel: text.time };
}

/**
 * Every arrival window a customer can still book, soonest first, from today
 * through `settings.maxDaysAhead` days ahead (or `days` when given).
 *
 * Left out: windows starting sooner than the minimum notice, days inside a
 * time-off range, windows already holding `capacityPerWindow` overlapping
 * bookings, and days that already hold `maxPerDay` bookings. Never throws:
 * settings that cannot be read simply produce fewer or no windows.
 */
export function generateSlots(input: SlotInput): Slot[] {
  const ctx = prepare(input);
  if (!ctx) return [];
  return Array.from(openWindows(ctx), (window) => toSlot(window, ctx.zone.name));
}

/**
 * The open window that starts at exactly `start`, or null. Re-checks a
 * customer's choice at booking time against the same rules as `generateSlots`,
 * so a time that was never offered (off the grid, too soon, full) is refused.
 */
export function isSlotAvailable(input: SlotInput, start: Date): Slot | null {
  const ctx = prepare(input);
  const startMs = start instanceof Date ? start.getTime() : Number.NaN;
  if (!ctx || !Number.isFinite(startMs)) return null;
  const day = dayNumberAt(ctx.zone, startMs);
  if (!(day >= ctx.today && day <= ctx.lastDay)) return null;
  const match = windowsOn(ctx, day).find((window) => window.startMs === startMs);
  return match ? toSlot(match, ctx.zone.name) : null;
}

/**
 * The soonest open window, or null when there is none. With `withinHours`,
 * null also when the soonest one starts later than that many hours from now:
 * `nextOpenSlot(input, 48) === null` is the dashboard's "nothing bookable in
 * the next 48 hours" warning.
 */
export function nextOpenSlot(input: SlotInput, withinHours?: number): Slot | null {
  const ctx = prepare(input);
  if (!ctx) return null;
  // The generator works a day at a time, so this stops at the first day with an opening.
  const first = openWindows(ctx).next();
  if (first.done) return null;
  const tooLate = withinHours !== undefined && first.value.startMs > ctx.nowMs + withinHours * HOUR_MS;
  return tooLate ? null : toSlot(first.value, ctx.zone.name);
}

// ───────────────────────────── Presentation ─────────────────────────────

function byStart(a: Slot, b: Slot): number {
  return a.start.getTime() - b.start.getTime();
}

/**
 * The few soonest openings shown as one-tap choices. Soonest wins, but three
 * near-identical times are a poor choice set, so while alternatives exist a
 * day contributes at most two picks and picks on a day do not overlap each
 * other. When there are not enough alternatives the soonest remaining windows
 * fill the gaps.
 */
export function quickPicks(slots: Slot[], count: number = DEFAULT_QUICK_PICKS): Slot[] {
  const wanted = Number.isNaN(count) ? 0 : Math.max(0, Math.floor(count));
  const picked: Slot[] = [];
  const passedOver: Slot[] = [];
  const picksPerDay = new Map<string, number>();
  for (const slot of [...slots].sort(byStart)) {
    if (picked.length >= wanted) break;
    const onDay = picksPerDay.get(slot.day) ?? 0;
    const repeatsAPick = picked.some((pick) => pick.day === slot.day && pick.end.getTime() > slot.start.getTime());
    if (onDay >= MAX_QUICK_PICKS_PER_DAY || repeatsAPick) {
      passedOver.push(slot);
      continue;
    }
    picked.push(slot);
    picksPerDay.set(slot.day, onDay + 1);
  }
  return [...picked, ...passedOver.slice(0, wanted - picked.length)].sort(byStart);
}

/** Slots grouped into local days for the calendar view, days and times ascending. */
export function groupByDay(slots: Slot[]): { day: string; dayLabel: string; slots: Slot[] }[] {
  const days = new Map<string, { day: string; dayLabel: string; slots: Slot[] }>();
  for (const slot of [...slots].sort(byStart)) {
    const group = days.get(slot.day);
    if (group) group.slots.push(slot);
    else days.set(slot.day, { day: slot.day, dayLabel: slot.dayLabel, slots: [slot] });
  }
  return [...days.values()];
}
