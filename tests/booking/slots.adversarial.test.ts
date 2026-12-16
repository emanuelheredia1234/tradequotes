import { describe, expect, it } from "vitest";
import { defaultSettings } from "@/lib/defaults";
import { formatWindow } from "@/lib/format";
import type { BookingSettings, TimeWindow, Weekday } from "@/lib/types";
import { generateSlots, isSlotAvailable, nextOpenSlot, quickPicks, type Busy, type Slot, type SlotInput } from "@/server/booking/slots";

/**
 * Review tests for the booking engine. The engine's answers are compared with
 * a brute-force reference that shares none of its code or its clock library:
 * it asks Intl what the wall clock shows at every minute of the horizon and
 * applies the booking rules to each minute literally.
 */

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const NEW_YORK = "America/New_York";
const LONDON = "Europe/London";
const LORD_HOWE = "Australia/Lord_Howe";
const WEEKDAYS_FROM_SUNDAY: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

// ───────────────────────────── Brute-force reference ─────────────────────────────

/** What the wall clock shows at an instant, written as if it were UTC and cut to the minute. */
function wallReader(zone: string): (instantMs: number) => number {
  const format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  return (instantMs) => {
    const part: Record<string, number> = {};
    for (const { type, value } of format.formatToParts(instantMs)) part[type] = Number(value);
    return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute);
  };
}

const STRICT_CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Opening hours in minutes after midnight, or null when either time is not a real clock time or the end does not follow the start. */
function openMinutes(window: TimeWindow): { opens: number; closes: number } | null {
  const read = (value: unknown) => {
    const match = typeof value === "string" ? STRICT_CLOCK.exec(value) : null;
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  };
  const opens = read(window.start);
  const closes = window.end === "24:00" || window.end === "00:00" ? 1440 : read(window.end);
  return opens === null || closes === null || closes <= opens ? null : { opens, closes };
}

/** Most bookings in progress at any one moment of [startMs, endMs). The peak is always reached at the start or as a booking begins. */
function peakInProgress(busy: Busy[], startMs: number, endMs: number): number {
  const moments = [startMs, ...busy.map((b) => b.startsAt.getTime()).filter((ms) => ms > startMs && ms < endMs)];
  return Math.max(...moments.map((moment) => busy.filter((b) => b.startsAt.getTime() <= moment && moment < b.endsAt.getTime()).length));
}

interface Expected {
  start: string;
  end: string;
  day: string;
}

/**
 * Every bookable window, found by visiting each minute from before the start
 * of today to after the last day. Only for settings that are already sane.
 *
 * A window is the stretch between two clock readings. A reading that happens
 * twice (autumn) means its first occurrence; an end reading that never
 * happens (spring) is replaced by the start plus the window's length.
 */
function bruteForce(input: SlotInput, zone: string = input.timezone): Expected[] {
  const rules = input.settings;
  const wall = wallReader(zone);
  const nowMs = input.now.getTime();
  const today = Math.floor(wall(nowMs) / DAY);
  const lastDay = today + (input.days ?? rules.maxDaysAhead);
  const isoDay = (wallMs: number) => new Date(wallMs).toISOString().slice(0, 10);

  const firstInstantShowing = new Map<number, number>();
  const scanFrom = Math.floor(nowMs / MINUTE) * MINUTE - 27 * HOUR;
  const scanTo = nowMs + (lastDay - today + 3) * DAY;
  for (let instant = scanFrom; instant <= scanTo; instant += MINUTE) {
    const shown = wall(instant);
    if (!firstInstantShowing.has(shown)) firstInstantShowing.set(shown, instant);
  }

  const bookingsOn = new Map<string, number>();
  for (const booking of input.busy) {
    const day = isoDay(wall(booking.startsAt.getTime()));
    bookingsOn.set(day, (bookingsOn.get(day) ?? 0) + 1);
  }

  const found: Expected[] = [];
  for (const [shown, instant] of firstInstantShowing) {
    const dayNumber = Math.floor(shown / DAY);
    if (dayNumber < today || dayNumber > lastDay) continue;
    const day = isoDay(shown);
    const minute = (shown - dayNumber * DAY) / MINUTE;
    const onGrid = rules.hours[WEEKDAYS_FROM_SUNDAY[new Date(shown).getUTCDay()]].some((window) => {
      const open = openMinutes(window);
      return open !== null && minute >= open.opens && (minute - open.opens) % rules.slotStepMinutes === 0 && minute + rules.windowMinutes <= open.closes;
    });
    if (!onGrid) continue;
    if (instant < nowMs + rules.minNoticeHours * HOUR) continue;
    if (rules.timeOff.some(({ from, to }) => (from <= to ? day >= from && day <= to : day >= to && day <= from))) continue;
    if ((bookingsOn.get(day) ?? 0) >= rules.maxPerDay) continue;
    const end = firstInstantShowing.get(shown + rules.windowMinutes * MINUTE) ?? instant + rules.windowMinutes * MINUTE;
    if (peakInProgress(input.busy, instant, end) >= rules.capacityPerWindow) continue;
    found.push({ start: new Date(instant).toISOString(), end: new Date(end).toISOString(), day });
  }
  return found.sort((a, b) => a.start.localeCompare(b.start));
}

const plain = (slots: Slot[]): Expected[] => slots.map((slot) => ({ start: slot.start.toISOString(), end: slot.end.toISOString(), day: slot.day }));

// ───────────────────────────── Builders ─────────────────────────────

function settings(overrides: Partial<BookingSettings> = {}): BookingSettings {
  return { ...defaultSettings().booking, minNoticeHours: 0, maxPerDay: 1000, ...overrides };
}

function everyDay(windows: TimeWindow[]): BookingSettings["hours"] {
  return { mon: windows, tue: windows, wed: windows, thu: windows, fri: windows, sat: windows, sun: windows };
}

const closed = (): BookingSettings["hours"] => everyDay([]);

/** The first instant at which clocks in `zone` show `local` ("2027-03-14T01:30"); throws for a reading that never happens. */
function at(local: string, zone: string): Date {
  const wall = wallReader(zone);
  const target = Date.parse(`${local}:00.000Z`);
  for (let instant = target - 15 * HOUR; instant <= target + 15 * HOUR; instant += MINUTE) if (wall(instant) === target) return new Date(instant);
  throw new Error(`${local} never happens in ${zone}`);
}

function booked(localStart: string, localEnd: string, zone: string = NEW_YORK): Busy {
  return { startsAt: at(localStart, zone), endsAt: at(localEnd, zone) };
}

/** Local start times ("01:30") of slots, as an independent formatter reads them. */
function clocks(slots: Slot[], zone: string): string[] {
  const format = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
  return slots.map((slot) => format.format(slot.start));
}

const starts = (slots: Slot[]) => slots.map((slot) => slot.start.toISOString());
const minutesLong = (slot: Slot) => (slot.end.getTime() - slot.start.getTime()) / MINUTE;

/** Monday 2027-01-04, midnight in New York, with ordinary settings. */
function monday(overrides: Partial<BookingSettings> = {}, extra: Partial<SlotInput> = {}): SlotInput {
  return { settings: settings(overrides), timezone: NEW_YORK, now: at("2027-01-04T00:00", NEW_YORK), busy: [], days: 0, ...extra };
}

// ───────────────────────────── Daylight-saving changes ─────────────────────────────

describe("daylight-saving changes", () => {
  const smallHours = everyDay([{ start: "00:00", end: "05:00" }]);

  it("New York, spring forward (2027-03-14): 02:00 to 02:59 never happens", () => {
    const input: SlotInput = { settings: settings({ windowMinutes: 60, slotStepMinutes: 30, hours: smallHours }), timezone: NEW_YORK, now: at("2027-03-14T00:00", NEW_YORK), busy: [], days: 0 };
    const slots = generateSlots(input);
    expect(clocks(slots, NEW_YORK)).toEqual(["00:00", "00:30", "01:00", "01:30", "03:00", "03:30", "04:00"]);
    expect(starts(slots).slice(2, 5)).toEqual(["2027-03-14T06:00:00.000Z", "2027-03-14T06:30:00.000Z", "2027-03-14T07:00:00.000Z"]);
    // No customer is told to expect a visit across an hour that is not there: every window is a real hour long.
    expect(slots.map(minutesLong)).toEqual([60, 60, 60, 60, 60, 60, 60]);
    expect(slots.every((slot) => slot.day === "2027-03-14")).toBe(true);
    expect(plain(slots)).toEqual(bruteForce(input));
  });

  it("New York, fall back (2027-11-07): 01:00 to 01:59 happens twice and is offered once", () => {
    const input: SlotInput = { settings: settings({ windowMinutes: 60, slotStepMinutes: 30, hours: smallHours }), timezone: NEW_YORK, now: at("2027-11-07T00:00", NEW_YORK), busy: [], days: 0 };
    const slots = generateSlots(input);
    expect(clocks(slots, NEW_YORK)).toEqual(["00:00", "00:30", "01:00", "01:30", "02:00", "02:30", "03:00", "03:30", "04:00"]);
    expect(new Set(starts(slots)).size).toBe(slots.length);
    // 01:00 and 01:30 are the first pass (EDT, UTC-4); 02:00 is unambiguous again (EST, UTC-5).
    expect(starts(slots).slice(2, 5)).toEqual(["2027-11-07T05:00:00.000Z", "2027-11-07T05:30:00.000Z", "2027-11-07T07:00:00.000Z"]);
    expect(plain(slots)).toEqual(bruteForce(input));
    // The second pass of 01:30 was never offered, so it cannot be booked.
    expect(isSlotAvailable(input, new Date("2027-11-07T06:30:00.000Z"))).toBeNull();
    expect(isSlotAvailable(input, new Date("2027-11-07T05:30:00.000Z"))).not.toBeNull();
  });

  it("a booking in the second pass of the repeated hour does not close the first-pass window", () => {
    const input: SlotInput = {
      settings: settings({ windowMinutes: 30, slotStepMinutes: 30, hours: everyDay([{ start: "01:00", end: "01:30" }]) }),
      timezone: NEW_YORK,
      now: at("2027-11-07T00:00", NEW_YORK),
      busy: [{ startsAt: new Date("2027-11-07T06:00:00.000Z"), endsAt: new Date("2027-11-07T06:30:00.000Z") }],
      days: 0,
    };
    expect(starts(generateSlots(input))).toEqual(["2027-11-07T05:00:00.000Z"]);
  });

  it("London: clocks skip 01:00 on 2027-03-28 and repeat 01:00 on 2027-10-31", () => {
    const rules = settings({ windowMinutes: 30, slotStepMinutes: 30, hours: everyDay([{ start: "00:00", end: "03:00" }]) });
    const spring: SlotInput = { settings: rules, timezone: LONDON, now: at("2027-03-28T00:00", LONDON), busy: [], days: 0 };
    expect(clocks(generateSlots(spring), LONDON)).toEqual(["00:00", "00:30", "02:00", "02:30"]);
    expect(starts(generateSlots(spring))).toEqual(["2027-03-28T00:00:00.000Z", "2027-03-28T00:30:00.000Z", "2027-03-28T01:00:00.000Z", "2027-03-28T01:30:00.000Z"]);
    expect(plain(generateSlots(spring))).toEqual(bruteForce(spring));

    const autumn: SlotInput = { settings: rules, timezone: LONDON, now: at("2027-10-31T00:00", LONDON), busy: [], days: 0 };
    expect(clocks(generateSlots(autumn), LONDON)).toEqual(["00:00", "00:30", "01:00", "01:30", "02:00", "02:30"]);
    expect(starts(generateSlots(autumn))).toEqual([
      "2027-10-30T23:00:00.000Z",
      "2027-10-30T23:30:00.000Z",
      "2027-10-31T00:00:00.000Z",
      "2027-10-31T00:30:00.000Z",
      "2027-10-31T02:00:00.000Z",
      "2027-10-31T02:30:00.000Z",
    ]);
    expect(plain(generateSlots(autumn))).toEqual(bruteForce(autumn));
  });

  it("Lord Howe Island: a 30-minute change, forward on 2027-10-03 and back on 2027-04-04", () => {
    const rules = settings({ windowMinutes: 15, slotStepMinutes: 15, hours: everyDay([{ start: "01:15", end: "03:00" }]) });
    // 02:00 jumps to 02:30 (UTC+10:30 to UTC+11).
    const forward: SlotInput = { settings: rules, timezone: LORD_HOWE, now: at("2027-10-03T00:00", LORD_HOWE), busy: [], days: 0 };
    expect(clocks(generateSlots(forward), LORD_HOWE)).toEqual(["01:15", "01:30", "01:45", "02:30", "02:45"]);
    expect(starts(generateSlots(forward)).slice(2, 4)).toEqual(["2027-10-02T15:15:00.000Z", "2027-10-02T15:30:00.000Z"]);
    expect(plain(generateSlots(forward))).toEqual(bruteForce(forward));

    // 02:00 falls back to 01:30 (UTC+11 to UTC+10:30): 01:30 and 01:45 happen twice.
    const back: SlotInput = { settings: rules, timezone: LORD_HOWE, now: at("2027-04-04T00:00", LORD_HOWE), busy: [], days: 0 };
    const offered = generateSlots(back);
    expect(clocks(offered, LORD_HOWE)).toEqual(["01:15", "01:30", "01:45", "02:00", "02:15", "02:30", "02:45"]);
    expect(starts(offered).slice(0, 4)).toEqual(["2027-04-03T14:15:00.000Z", "2027-04-03T14:30:00.000Z", "2027-04-03T14:45:00.000Z", "2027-04-03T15:30:00.000Z"]);
    expect(plain(offered)).toEqual(bruteForce(back));
  });

  it("keeps ordinary working hours on the same clock times across a change inside the horizon", () => {
    for (const [zone, saturdayBefore] of [[NEW_YORK, "2027-03-13"], [NEW_YORK, "2027-11-06"], [LONDON, "2027-03-27"], [LORD_HOWE, "2027-10-02"], [LORD_HOWE, "2027-04-03"]] as const) {
      const input: SlotInput = { settings: settings({ hours: everyDay([{ start: "08:00", end: "18:00" }]) }), timezone: zone, now: at(`${saturdayBefore}T00:00`, zone), busy: [], days: 2 };
      const slots = generateSlots(input);
      expect(clocks(slots, zone), `${zone} ${saturdayBefore}`).toEqual([...Array(3)].flatMap(() => ["08:00", "10:00", "12:00", "14:00", "16:00"]));
      expect(plain(slots), `${zone} ${saturdayBefore}`).toEqual(bruteForce(input));
    }
  });

  it("where midnight itself is skipped (Havana, 2027-03-14) the evening before still closes at midnight", () => {
    const zone = "America/Havana";
    const input: SlotInput = { settings: settings({ windowMinutes: 60, slotStepMinutes: 60, hours: everyDay([{ start: "22:00", end: "00:00" }, { start: "00:00", end: "02:00" }]) }), timezone: zone, now: at("2027-03-13T12:00", zone), busy: [], days: 1 };
    const slots = generateSlots(input);
    expect(slots.map((slot) => `${slot.day} ${clocks([slot], zone)[0]}`)).toEqual(["2027-03-13 22:00", "2027-03-13 23:00", "2027-03-14 01:00", "2027-03-14 22:00", "2027-03-14 23:00"]);
    expect(slots.map(minutesLong)).toEqual([60, 60, 60, 60, 60]);
    expect(plain(slots)).toEqual(bruteForce(input));
  });
});

// ───────────────────────────── Midnight and the date line ─────────────────────────────

describe("windows around midnight", () => {
  it("a window may end exactly at midnight, written as 00:00 or 24:00", () => {
    for (const end of ["00:00", "24:00"]) {
      const slots = generateSlots(monday({ hours: everyDay([{ start: "20:00", end }]) }));
      expect(clocks(slots, NEW_YORK), end).toEqual(["20:00", "22:00"]);
      expect(slots[1].end.toISOString()).toBe(at("2027-01-05T00:00", NEW_YORK).toISOString());
      expect(slots[1].day).toBe("2027-01-04");
    }
  });

  it("never lets a window run past midnight into the next day", () => {
    const slots = generateSlots(monday({ windowMinutes: 120, slotStepMinutes: 60, hours: everyDay([{ start: "21:30", end: "00:00" }]) }));
    expect(clocks(slots, NEW_YORK)).toEqual(["21:30"]);
  });

  it("opening hours whose end is before their start offer nothing rather than something surprising", () => {
    for (const window of [{ start: "22:00", end: "02:00" }, { start: "18:00", end: "08:00" }, { start: "12:00", end: "12:00" }, { start: "00:01", end: "00:00" }]) {
      const slots = generateSlots(monday({ hours: everyDay([window]) }, { days: 3 }));
      expect(plain(slots), JSON.stringify(window)).toEqual(bruteForce(monday({ hours: everyDay([window]) }, { days: 3 })));
    }
    expect(generateSlots(monday({ hours: everyDay([{ start: "22:00", end: "02:00" }]) }, { days: 3 }))).toEqual([]);
    expect(generateSlots(monday({ hours: everyDay([{ start: "12:00", end: "12:00" }]) }, { days: 3 }))).toEqual([]);
  });

  it("a booking that crosses midnight closes the last window of one day and the first of the next", () => {
    const hours = everyDay([{ start: "00:00", end: "02:00" }, { start: "22:00", end: "00:00" }]);
    const input = monday({ hours }, { days: 1, busy: [booked("2027-01-04T23:00", "2027-01-05T01:00")] });
    expect(generateSlots(input).map((slot) => `${slot.day} ${clocks([slot], NEW_YORK)[0]}`)).toEqual(["2027-01-04 00:00", "2027-01-05 22:00"]);
    expect(plain(generateSlots(input))).toEqual(bruteForce(input));
  });
});

describe("a local date that is not the UTC date", () => {
  const cases: { zone: string; now: string; localDay: string }[] = [
    // UTC+14: already Tuesday while UTC is still Monday morning.
    { zone: "Pacific/Kiritimati", now: "2027-01-04T11:00:00.000Z", localDay: "2027-01-05" },
    // UTC-11: still Sunday while UTC is Monday morning.
    { zone: "Pacific/Pago_Pago", now: "2027-01-04T10:00:00.000Z", localDay: "2027-01-03" },
    { zone: "Pacific/Auckland", now: "2027-01-04T12:30:00.000Z", localDay: "2027-01-05" },
    // 23:00 on Monday in Los Angeles, already Tuesday in UTC; the 23:00 window starts this very minute.
    { zone: "America/Los_Angeles", now: "2027-01-05T07:00:00.000Z", localDay: "2027-01-04" },
  ];

  it.each(cases)("$zone: today, the day label and time off follow the local calendar", ({ zone, now, localDay }) => {
    const base: SlotInput = { settings: settings({ windowMinutes: 60, slotStepMinutes: 60, hours: everyDay([{ start: "00:00", end: "00:00" }]) }), timezone: zone, now: new Date(now), busy: [], days: 1 };
    const slots = generateSlots(base);
    expect(slots[0].day).toBe(localDay);
    expect(new Set(slots.map((slot) => slot.day)).size).toBe(2);
    expect(plain(slots)).toEqual(bruteForce(base));

    const away: SlotInput = { ...base, settings: { ...base.settings, timeOff: [{ from: localDay, to: localDay }] } };
    expect(generateSlots(away).some((slot) => slot.day === localDay)).toBe(false);
    expect(plain(generateSlots(away))).toEqual(bruteForce(away));
  });

  it.each(cases)("$zone: the daily limit counts a booking on the local day it starts", ({ zone, now, localDay }) => {
    const input: SlotInput = {
      settings: settings({ maxPerDay: 1, capacityPerWindow: 5, hours: everyDay([{ start: "00:00", end: "00:00" }]) }),
      timezone: zone,
      now: new Date(now),
      busy: [{ startsAt: new Date(Date.parse(now) + MINUTE), endsAt: new Date(Date.parse(now) + 2 * MINUTE) }],
      days: 1,
    };
    const slots = generateSlots(input);
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.some((slot) => slot.day === localDay)).toBe(false);
    expect(plain(slots)).toEqual(bruteForce(input));
  });
});

// ───────────────────────────── Notice ─────────────────────────────

describe("minimum notice", () => {
  it("0 hours: a window starting this very millisecond can be booked, one that started a millisecond ago cannot", () => {
    const eight = at("2027-01-04T08:00", NEW_YORK);
    expect(clocks(generateSlots(monday({}, { now: eight })), NEW_YORK)[0]).toBe("08:00");
    expect(clocks(generateSlots(monday({}, { now: new Date(eight.getTime() + 1) })), NEW_YORK)[0]).toBe("10:00");
    expect(isSlotAvailable(monday({}, { now: new Date(eight.getTime() + 1) }), eight)).toBeNull();
  });

  it("72 hours: the first window is the first one at least 72 real hours away", () => {
    const now = at("2027-01-04T10:00", NEW_YORK);
    const input = monday({ minNoticeHours: 72 }, { now, days: 14 });
    const slots = generateSlots(input);
    expect(slots[0].start.toISOString()).toBe(at("2027-01-07T10:00", NEW_YORK).toISOString());
    expect(slots.every((slot) => slot.start.getTime() - now.getTime() >= 72 * HOUR)).toBe(true);
    expect(plain(slots)).toEqual(bruteForce({ ...input, days: 14 }));
  });

  it("72 hours across a clock change are real hours, not clock hours", () => {
    // Friday 10:00 EST plus 72 real hours is Monday 11:00 EDT, so Monday's 10:00 window is too soon.
    const now = at("2027-03-12T10:00", NEW_YORK);
    const input: SlotInput = { settings: settings({ minNoticeHours: 72 }), timezone: NEW_YORK, now, busy: [], days: 4 };
    expect(generateSlots(input)[0].start.toISOString()).toBe(at("2027-03-15T12:00", NEW_YORK).toISOString());
    expect(plain(generateSlots(input))).toEqual(bruteForce(input));
  });

  it("notice longer than the horizon leaves nothing", () => {
    expect(generateSlots(monday({ minNoticeHours: 72 }, { days: 2 }))).toEqual([]);
    expect(nextOpenSlot(monday({ minNoticeHours: 72 }, { days: 2 }))).toBeNull();
  });
});

// ───────────────────────────── Grid and capacity ─────────────────────────────

describe("window length that is not a multiple of the step", () => {
  const cases: { window: number; step: number; open: TimeWindow; expected: string[] }[] = [
    { window: 50, step: 20, open: { start: "08:00", end: "10:00" }, expected: ["08:00", "08:20", "08:40", "09:00"] },
    { window: 45, step: 60, open: { start: "08:00", end: "10:45" }, expected: ["08:00", "09:00", "10:00"] },
    { window: 100, step: 35, open: { start: "07:10", end: "10:00" }, expected: ["07:10", "07:45", "08:20"] },
    { window: 25, step: 10, open: { start: "23:20", end: "00:00" }, expected: ["23:20", "23:30"] },
  ];

  it.each(cases)("$window-minute windows every $step minutes", ({ window, step, open, expected }) => {
    const input = monday({ windowMinutes: window, slotStepMinutes: step, hours: everyDay([open]) });
    const slots = generateSlots(input);
    expect(clocks(slots, NEW_YORK)).toEqual(expected);
    expect(slots.every((slot) => minutesLong(slot) === window)).toBe(true);
    expect(plain(slots)).toEqual(bruteForce(input));
  });
});

describe("capacity with overlapping windows", () => {
  const hourly = { windowMinutes: 120, slotStepMinutes: 60, hours: everyDay([{ start: "08:00", end: "14:00" }]) };
  const day = (from: string, to: string) => booked(`2027-01-04T${from}`, `2027-01-04T${to}`);

  it("one crew: a booking closes every window that overlaps it and no other", () => {
    const input = monday(hourly, { busy: [day("10:00", "12:00")] });
    expect(clocks(generateSlots(input), NEW_YORK)).toEqual(["08:00", "12:00"]);
  });

  it("two crews: back-to-back bookings keep only one crew busy, so the window across them stays open", () => {
    // Crew A does 08-10 and 10-12; crew B is free for 09-11.
    const input = monday({ ...hourly, capacityPerWindow: 2 }, { busy: [day("08:00", "10:00"), day("10:00", "12:00")] });
    expect(clocks(generateSlots(input), NEW_YORK)).toEqual(["08:00", "09:00", "10:00", "11:00", "12:00"]);
    expect(isSlotAvailable(input, at("2027-01-04T09:00", NEW_YORK))).not.toBeNull();
  });

  it("two crews: a window is closed exactly while both are busy at the same moment", () => {
    const input = monday({ ...hourly, capacityPerWindow: 2 }, { busy: [day("08:00", "10:00"), day("09:00", "11:00")] });
    // Both crews are out from 09:00 to 10:00; every window touching that hour is full.
    expect(clocks(generateSlots(input), NEW_YORK)).toEqual(["10:00", "11:00", "12:00"]);
  });

  it("three crews with a chain of staggered bookings", () => {
    const taken = [day("08:00", "10:00"), day("09:00", "11:00"), day("10:00", "12:00"), day("11:00", "13:00")];
    // Never more than two in progress at once, so a third crew can take any window.
    expect(clocks(generateSlots(monday({ ...hourly, capacityPerWindow: 3 }, { busy: taken })), NEW_YORK)).toEqual(["08:00", "09:00", "10:00", "11:00", "12:00"]);
    // With two crews only the 12:00 window, which meets just the last booking, stays open.
    expect(clocks(generateSlots(monday({ ...hourly, capacityPerWindow: 2 }, { busy: taken })), NEW_YORK)).toEqual(["12:00"]);
  });

  it("accepting every offered window in turn never needs more crews than there are", () => {
    for (const capacity of [1, 2, 3]) {
      const rules = { ...hourly, capacityPerWindow: capacity, hours: everyDay([{ start: "08:00", end: "18:00" }]) };
      const taken: Busy[] = [];
      // Book the latest window still on offer until none is left: late-first leaves the awkward gaps.
      for (;;) {
        const open = generateSlots(monday(rules, { busy: taken }));
        const choice = open[Math.floor(open.length / 2)];
        if (!choice) break;
        taken.push({ startsAt: choice.start, endsAt: choice.end });
      }
      const moments = taken.map((b) => b.startsAt.getTime());
      const mostAtOnce = Math.max(...moments.map((moment) => taken.filter((b) => b.startsAt.getTime() <= moment && moment < b.endsAt.getTime()).length));
      expect(mostAtOnce, `capacity ${capacity}`).toBe(capacity);
    }
  });
});

describe("bookings that touch a window's edge", () => {
  const input = (busy: Busy[]) => monday({ hours: everyDay([{ start: "10:00", end: "12:00" }]) }, { busy });
  const ten = at("2027-01-04T10:00", NEW_YORK).getTime();
  const noon = at("2027-01-04T12:00", NEW_YORK).getTime();
  const span = (startMs: number, endMs: number): Busy => ({ startsAt: new Date(startMs), endsAt: new Date(endMs) });

  it("touching is not overlapping, on either side", () => {
    expect(generateSlots(input([span(ten - 2 * HOUR, ten), span(noon, noon + 2 * HOUR)]))).toHaveLength(1);
  });

  it("one millisecond inside is overlapping, on either side", () => {
    expect(generateSlots(input([span(ten - 2 * HOUR, ten + 1)]))).toEqual([]);
    expect(generateSlots(input([span(noon - 1, noon + 2 * HOUR)]))).toEqual([]);
  });

  it("a booking that ends as another begins inside the window counts as one crew, not two", () => {
    const relay = [span(ten, ten + HOUR), span(ten + HOUR, noon)];
    expect(generateSlots(monday({ capacityPerWindow: 2, hours: everyDay([{ start: "10:00", end: "12:00" }]) }, { busy: relay }))).toHaveLength(1);
    expect(generateSlots(input(relay))).toEqual([]);
  });
});

// ───────────────────────────── Limits and unreadable settings ─────────────────────────────

describe("nothing to offer", () => {
  const cases: { name: string; overrides: Partial<BookingSettings> }[] = [
    { name: "capacityPerWindow 0", overrides: { capacityPerWindow: 0 } },
    { name: "maxPerDay 0", overrides: { maxPerDay: 0 } },
    { name: "no opening hours at all", overrides: { hours: closed() } },
    { name: "time off covering the horizon", overrides: { timeOff: [{ from: "2027-01-01", to: "2027-02-28" }] } },
  ];

  it.each(cases)("$name", ({ overrides }) => {
    const input = monday(overrides, { days: 20 });
    expect(generateSlots(input)).toEqual([]);
    expect(bruteForce(input)).toEqual([]);
    expect(nextOpenSlot(input)).toBeNull();
    expect(isSlotAvailable(input, at("2027-01-05T10:00", NEW_YORK))).toBeNull();
    expect(quickPicks(generateSlots(input))).toEqual([]);
  });

  it("hours missing for some weekdays or missing altogether do not throw", () => {
    const partial = { mon: [{ start: "08:00", end: "10:00" }] } as unknown as BookingSettings["hours"];
    expect(clocks(generateSlots(monday({ hours: partial }, { days: 6 })), NEW_YORK)).toEqual(["08:00"]);
    expect(generateSlots(monday({ hours: undefined as unknown as BookingSettings["hours"] }, { days: 6 }))).toEqual([]);
    expect(generateSlots(monday({ hours: null as unknown as BookingSettings["hours"] }, { days: 6 }))).toEqual([]);
  });
});

describe("malformed opening times", () => {
  const bad: [string, string][] = [
    ["25:00", "26:00"],
    ["08:00", "25:00"],
    ["9:00", "11:00"],
    ["09:00", "11:0"],
    ["", "11:00"],
    ["09:00", ""],
    ["ab:cd", "ef:gh"],
    ["09:60", "11:00"],
    ["09:00", "24:01"],
    ["24:00", "24:00"],
    ["-9:00", "11:00"],
    ["09:00 ", "11:00"],
    ["09:00", "11:00\n"],
    ["０９:００", "11:00"],
    ["09.00", "11.00"],
    ["0900", "1100"],
    ["09:00:00", "11:00:00"],
    ["1e1:00", "12:00"],
  ];

  it.each(bad)("%j to %j opens nothing and leaves the day's other hours alone", (start, end) => {
    const alone = monday({ hours: everyDay([{ start, end }]) }, { days: 2 });
    expect(generateSlots(alone)).toEqual([]);
    const mixed = monday({ hours: everyDay([{ start, end }, { start: "14:00", end: "16:00" }]) });
    expect(clocks(generateSlots(mixed), NEW_YORK)).toEqual(["14:00"]);
    expect(plain(generateSlots(mixed))).toEqual(bruteForce(mixed));
  });

  it("times that are not strings at all are ignored too", () => {
    const junk = [{ start: 900, end: 1100 }, { start: null, end: "11:00" }, null, "09:00-11:00", { end: "11:00" }, [], { start: ["09:00"], end: "11:00" }] as unknown as TimeWindow[];
    expect(generateSlots(monday({ hours: everyDay(junk) }, { days: 2 }))).toEqual([]);
  });
});

describe("time off", () => {
  const week = (timeOff: BookingSettings["timeOff"]) => monday({ timeOff, hours: everyDay([{ start: "10:00", end: "12:00" }]) }, { days: 6 });
  const days = (input: SlotInput) => generateSlots(input).map((slot) => slot.day.slice(8));

  it("is inclusive at both ends", () => {
    expect(days(week([{ from: "2027-01-05", to: "2027-01-07" }]))).toEqual(["04", "08", "09", "10"]);
  });

  it("entered backwards still blocks the days between: wrongly offering a visit is the costlier mistake", () => {
    expect(days(week([{ from: "2027-01-07", to: "2027-01-05" }]))).toEqual(["04", "08", "09", "10"]);
    expect(isSlotAvailable(week([{ from: "2027-01-07", to: "2027-01-05" }]), at("2027-01-06T10:00", NEW_YORK))).toBeNull();
  });

  it("ignores entries that are not dates without losing the valid ones", () => {
    const mixed = [{ from: "", to: "" }, { from: "tomorrow", to: "2027-01-09" }, { from: "2027-1-5", to: "2027-1-6" }, { from: "2027-01-08", to: "2027-01-08" }, { from: "2027-01-05" }] as BookingSettings["timeOff"];
    expect(days(week(mixed))).toEqual(["04", "05", "06", "07", "09", "10"]);
  });
});

describe("time zone that cannot be used", () => {
  it.each(["Mars/Olympus_Mons", "", "EST5EDT4", "UTC+25", "America/New_York; DROP", "null"])("%j is read as US Eastern", (timezone) => {
    const input = monday({}, { timezone });
    const slots = generateSlots(input);
    expect(plain(slots)).toEqual(bruteForce(input, NEW_YORK));
    expect(slots[0].label).toBe("Mon, Jan 4 · 8–10 am");
    expect(isSlotAvailable(input, slots[0].start)).toEqual(slots[0]);
  });

  it("a zone that is not even a string does not throw", () => {
    for (const timezone of [undefined, null, 5, {}] as unknown as string[]) {
      expect(starts(generateSlots(monday({}, { timezone })))).toEqual(starts(generateSlots(monday())));
    }
  });
});

// ───────────────────────────── isSlotAvailable and quickPicks ─────────────────────────────

describe("isSlotAvailable", () => {
  it("accepts the exact start and refuses a Date one millisecond either side", () => {
    const input = monday({}, { days: 3 });
    for (const slot of generateSlots(input)) {
      expect(isSlotAvailable(input, new Date(slot.start.getTime()))).toEqual(slot);
      expect(isSlotAvailable(input, new Date(slot.start.getTime() + 1))).toBeNull();
      expect(isSlotAvailable(input, new Date(slot.start.getTime() - 1))).toBeNull();
    }
  });

  it("refuses the first and last windows' neighbours across midnight", () => {
    const input = monday({ windowMinutes: 60, slotStepMinutes: 60, hours: everyDay([{ start: "00:00", end: "00:00" }]) }, { days: 1 });
    const midnight = at("2027-01-05T00:00", NEW_YORK);
    expect(isSlotAvailable(input, midnight)?.day).toBe("2027-01-05");
    expect(isSlotAvailable(input, new Date(midnight.getTime() - 1))).toBeNull();
    // The day after the horizon starts at the next midnight exactly.
    expect(isSlotAvailable(input, at("2027-01-05T23:00", NEW_YORK))).not.toBeNull();
    expect(isSlotAvailable(input, at("2027-01-06T00:00", NEW_YORK))).toBeNull();
  });

  it("refuses values that are not usable dates", () => {
    const input = monday();
    const eight = at("2027-01-04T08:00", NEW_YORK);
    for (const value of [new Date(Number.NaN), eight.toISOString(), eight.getTime(), null, undefined] as unknown as Date[]) expect(isSlotAvailable(input, value)).toBeNull();
  });
});

describe("quickPicks", () => {
  const slots = generateSlots(monday({}, { days: 0 }));

  it("returns all the slots there are when fewer exist than requested", () => {
    expect(quickPicks(slots.slice(0, 2), 3)).toEqual(slots.slice(0, 2));
    expect(quickPicks(slots.slice(0, 1), 3)).toEqual(slots.slice(0, 1));
    expect(quickPicks([], 3)).toEqual([]);
    expect(quickPicks(slots, 50)).toEqual(slots);
  });

  it("never returns more than requested, a slot twice, or anything for a count that is not a positive number", () => {
    for (const count of [1, 2, 3, 4, 5]) {
      const picks = quickPicks(slots, count);
      expect(picks).toHaveLength(count);
      expect(new Set(picks).size).toBe(count);
    }
    for (const count of [0, -1, Number.NaN, Number.NEGATIVE_INFINITY]) expect(quickPicks(slots, count)).toEqual([]);
    expect(quickPicks(slots, 2.9)).toHaveLength(2);
    expect(quickPicks(slots, Number.POSITIVE_INFINITY)).toEqual(slots);
  });

  it("always includes the soonest slot", () => {
    const week = generateSlots(monday({ windowMinutes: 120, slotStepMinutes: 30 }, { days: 6 }));
    for (const count of [1, 2, 3, 6]) expect(quickPicks(week, count)[0]).toEqual(week[0]);
  });
});

// ───────────────────────────── Labels ─────────────────────────────

describe("labels", () => {
  it("are what formatWindow prints for the window's two instants, on ordinary days and across clock changes", () => {
    const rules = settings({ windowMinutes: 90, slotStepMinutes: 30, hours: everyDay([{ start: "00:00", end: "06:00" }, { start: "10:30", end: "13:30" }, { start: "21:00", end: "00:00" }]) });
    for (const [zone, from] of [[NEW_YORK, "2027-03-12"], [NEW_YORK, "2027-11-05"], [LORD_HOWE, "2027-04-02"], [LONDON, "2027-10-29"], ["Asia/Kathmandu", "2027-06-01"]] as const) {
      const slots = generateSlots({ settings: rules, timezone: zone, now: at(`${from}T00:00`, zone), busy: [], days: 4 });
      // 18 windows a day on ordinary days, fewer on a day that loses an hour.
      expect(slots.length).toBeGreaterThan(80);
      for (const slot of slots) {
        const text = formatWindow(slot.start, slot.end, zone);
        expect({ label: slot.label, dayLabel: slot.dayLabel, timeLabel: slot.timeLabel }).toEqual({ label: text.full, dayLabel: text.day, timeLabel: text.time });
      }
    }
  });
});

// ───────────────────────────── Volume ─────────────────────────────

describe("performance", () => {
  const now = at("2027-01-04T00:00", NEW_YORK);
  // 500 bookings spread over the 60 days, partly stacked, none aligned to anything.
  const busy: Busy[] = Array.from({ length: 500 }, (_, index) => {
    const startMs = now.getTime() + index * 173 * MINUTE + (index % 7) * 11 * MINUTE;
    return { startsAt: new Date(startMs), endsAt: new Date(startMs + (60 + (index % 4) * 45) * MINUTE) };
  });

  function fastestOf(runs: number, work: () => void): number {
    let best = Number.POSITIVE_INFINITY;
    for (let run = 0; run < runs; run++) {
      const started = performance.now();
      work();
      best = Math.min(best, performance.now() - started);
    }
    return best;
  }

  // One crew against a booking roughly every three hours leaves few gaps; three crews leave many.
  const shapes: { name: string; overrides: Partial<BookingSettings>; atLeast: number }[] = [
    { name: "default two-hour windows", overrides: {}, atLeast: 5 },
    { name: "overlapping windows every 30 minutes, three crews, long days", overrides: { slotStepMinutes: 30, capacityPerWindow: 3, hours: everyDay([{ start: "06:00", end: "22:00" }]) }, atLeast: 500 },
  ];

  it.each(shapes)("60 days with 500 bookings in well under 100 ms: $name", ({ overrides, atLeast }) => {
    const input: SlotInput = { settings: settings(overrides), timezone: NEW_YORK, now, busy, days: 60 };
    const slots = generateSlots(input);
    expect(slots.length).toBeGreaterThanOrEqual(atLeast);
    // Fastest of several runs: the limit is about the algorithm, not about a busy CI machine.
    expect(fastestOf(5, () => generateSlots(input))).toBeLessThan(50);
    expect(fastestOf(5, () => isSlotAvailable(input, slots[slots.length - 1].start))).toBeLessThan(10);
    expect(fastestOf(5, () => nextOpenSlot(input))).toBeLessThan(10);
  });

  it("gives the same answer as the brute force with 500 bookings", () => {
    const input: SlotInput = { settings: settings({ slotStepMinutes: 30, capacityPerWindow: 2, maxPerDay: 9 }), timezone: NEW_YORK, now, busy, days: 60 };
    expect(plain(generateSlots(input))).toEqual(bruteForce(input));
  });
});

// ───────────────────────────── Random businesses against the brute force ─────────────────────────────

/** Deterministic generator (xorshift32), so a failure names a seed that replays it. */
function seeded(seed: number): () => number {
  let state = seed | 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4_294_967_296;
  };
}

const ZONES = [NEW_YORK, LONDON, LORD_HOWE, "America/Havana", "Pacific/Chatham", "Asia/Kathmandu", "Pacific/Kiritimati", "Pacific/Pago_Pago", "America/Phoenix", "America/St_Johns", "Australia/Adelaide"];

/** Instants in 2027 at which the zone's clocks change. */
function clockChanges(zone: string): number[] {
  const wall = wallReader(zone);
  const changes: number[] = [];
  let previous = wall(Date.UTC(2027, 0, 1)) - Date.UTC(2027, 0, 1);
  for (let instant = Date.UTC(2027, 0, 1); instant < Date.UTC(2028, 0, 1); instant += 15 * MINUTE) {
    const offset = wall(instant) - instant;
    if (offset !== previous) changes.push(instant);
    previous = offset;
  }
  return changes;
}

const CHANGES = new Map(ZONES.map((zone) => [zone, clockChanges(zone)]));
const hhmm = (minute: number) => (minute === 1440 ? "00:00" : `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`);

function randomBusiness(seed: number): SlotInput {
  const random = seeded(seed);
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)];

  const zone = pick(ZONES);
  const changes = CHANGES.get(zone) ?? [];
  // Two in three scenarios sit on a clock change when the zone has any.
  const anchor = changes.length > 0 && random() < 0.67 ? pick(changes) - int(0, 3) * DAY : Date.UTC(2027, 0, 1) + int(0, 360) * DAY;
  const now = new Date(anchor + int(-12 * 60, 12 * 60) * MINUTE + pick([0, 0, 1, 59_999, 30_000]));
  const horizon = int(0, 5);
  const windowMinutes = pick([15, 25, 30, 45, 60, 90, 120, 180]);
  const slotStepMinutes = pick([5, 15, 20, 30, 35, 45, 60, 120]);

  const hours = closed();
  for (const weekday of WEEKDAYS_FROM_SUNDAY) {
    hours[weekday] = Array.from({ length: int(0, 3) }, () => {
      const start = 5 * int(0, 280);
      return { start: hhmm(start), end: hhmm(Math.min(1440, start + 5 * int(1, 120))) };
    });
  }

  const busy: Busy[] = Array.from({ length: int(0, 25) }, () => {
    // Half the bookings sit on quarter hours so they touch window edges exactly; the rest fall anywhere.
    const raw = now.getTime() - DAY + random() * (horizon + 3) * DAY;
    const startMs = random() < 0.5 ? Math.round(raw / (15 * MINUTE)) * 15 * MINUTE : Math.round(raw);
    return { startsAt: new Date(startMs), endsAt: new Date(startMs + pick([1, 15 * MINUTE, 30 * MINUTE, windowMinutes * MINUTE, 3 * HOUR, 26 * HOUR])) };
  });

  const isoDay = (offsetDays: number) => new Date(wallReader(zone)(now.getTime()) + offsetDays * DAY).toISOString().slice(0, 10);
  const timeOff = Array.from({ length: int(0, 2) }, () => {
    const first = int(-1, horizon + 1);
    const range = { from: isoDay(first), to: isoDay(first + int(0, 2)) };
    return random() < 0.25 ? { from: range.to, to: range.from } : range;
  });

  return {
    settings: settings({ windowMinutes, slotStepMinutes, capacityPerWindow: int(0, 3), maxPerDay: int(0, 6), minNoticeHours: pick([0, 0, 0.25, 3, 24, 72]), maxDaysAhead: horizon, hours, timeOff }),
    timezone: zone,
    now,
    busy,
  };
}

describe("random businesses", () => {
  const SCENARIOS = 250;

  it("generateSlots offers exactly the windows the brute force finds, with the same ends and days", () => {
    let offered = 0;
    let unusualLength = 0;
    for (let seed = 1; seed <= SCENARIOS; seed++) {
      const input = randomBusiness(seed);
      const slots = generateSlots(input);
      expect(plain(slots), `seed ${seed} (${input.timezone}, now ${input.now.toISOString()})`).toEqual(bruteForce(input));
      offered += slots.length;
      unusualLength += slots.filter((slot) => minutesLong(slot) !== input.settings.windowMinutes).length;
    }
    // The comparison means little unless the scenarios produce windows, some of them across a clock change.
    expect(offered).toBeGreaterThan(SCENARIOS * 5);
    expect(unusualLength).toBeGreaterThan(0);
  });

  it("isSlotAvailable and nextOpenSlot agree with the brute force at and around every candidate instant", () => {
    for (let seed = 1; seed <= 80; seed++) {
      const input = randomBusiness(seed + 5000);
      const expected = bruteForce(input);
      const open = new Set(expected.map((slot) => Date.parse(slot.start)));
      const context = `seed ${seed + 5000} (${input.timezone})`;
      expect(nextOpenSlot(input)?.start.toISOString() ?? null, context).toBe(expected[0]?.start ?? null);

      const random = seeded(seed);
      const span = (input.settings.maxDaysAhead + 3) * DAY;
      const probes = [...open, ...Array.from({ length: 150 }, () => Math.round((input.now.getTime() - DAY + random() * span) / (5 * MINUTE)) * 5 * MINUTE)];
      for (const instant of probes) {
        expect(isSlotAvailable(input, new Date(instant)) !== null, `${context} at ${new Date(instant).toISOString()}`).toBe(open.has(instant));
        expect(isSlotAvailable(input, new Date(instant + 1)), `${context} just after ${new Date(instant).toISOString()}`).toBeNull();
      }
    }
  });
});
