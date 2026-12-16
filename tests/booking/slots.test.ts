import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { TIMEZONES, WEEKDAYS, defaultSettings } from "@/lib/defaults";
import type { BookingSettings, TimeWindow, Weekday } from "@/lib/types";
import { generateSlots, groupByDay, isSlotAvailable, nextOpenSlot, quickPicks, type Busy, type Slot, type SlotInput } from "@/server/booking/slots";

const NEW_YORK = "America/New_York";
const PHOENIX = "America/Phoenix";
const HONOLULU = "Pacific/Honolulu";
const BERLIN = "Europe/Berlin";
const HOUR_MS = 3_600_000;

// 2027-01-04 is a Monday. US clocks go forward on Sunday 2027-03-14 and back on Sunday 2027-11-07.

/** Default booking settings with no minimum notice, so a test states its own notice when it matters. */
function settings(overrides: Partial<BookingSettings> = {}): BookingSettings {
  return { ...defaultSettings().booking, minNoticeHours: 0, ...overrides };
}

function hoursOn(days: Partial<Record<Weekday, TimeWindow[]>>): BookingSettings["hours"] {
  return { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [], ...days };
}

function everyDay(windows: TimeWindow[]): BookingSettings["hours"] {
  return { mon: windows, tue: windows, wed: windows, thu: windows, fri: windows, sat: windows, sun: windows };
}

/** A local wall-clock time such as "2027-01-04T08:00" as an instant. */
function at(local: string, zone: string = NEW_YORK): Date {
  const time = DateTime.fromISO(local, { zone });
  if (!time.isValid) throw new Error(`bad test time ${local}`);
  return time.toJSDate();
}

function busy(localStart: string, localEnd: string, zone: string = NEW_YORK): Busy {
  return { startsAt: at(localStart, zone), endsAt: at(localEnd, zone) };
}

function input(overrides: Partial<SlotInput> = {}): SlotInput {
  return { settings: settings(), timezone: NEW_YORK, now: at("2027-01-04T00:00"), busy: [], ...overrides };
}

const clock = (date: Date, zone: string) => DateTime.fromJSDate(date, { zone }).toFormat("HH:mm");
const clocks = (slots: Slot[], zone: string = NEW_YORK) => slots.map((slot) => clock(slot.start, zone));
const utc = (slots: Slot[]) => slots.map((slot) => slot.start.toISOString());
const minutesLong = (slot: Slot) => (slot.end.getTime() - slot.start.getTime()) / 60_000;
const uniqueDays = (slots: Slot[]) => [...new Set(slots.map((slot) => slot.day))];

describe("generateSlots: an ordinary day", () => {
  it("offers two-hour arrival windows through the working day", () => {
    const slots = generateSlots(input({ days: 0 }));
    expect(clocks(slots)).toEqual(["08:00", "10:00", "12:00", "14:00", "16:00"]);
    expect(slots[0]).toEqual({
      start: new Date("2027-01-04T13:00:00.000Z"),
      end: new Date("2027-01-04T15:00:00.000Z"),
      day: "2027-01-04",
      label: "Mon, Jan 4 · 8–10 am",
      dayLabel: "Mon, Jan 4",
      timeLabel: "8–10 am",
    });
    expect(slots.map((slot) => slot.timeLabel)).toEqual(["8–10 am", "10 am – 12 pm", "12–2 pm", "2–4 pm", "4–6 pm"]);
  });

  it("labels a window the way customers read it", () => {
    const slots = generateSlots(input({ settings: settings({ hours: hoursOn({ tue: [{ start: "09:00", end: "11:00" }] }) }) }));
    expect(slots[0].label).toBe("Tue, Jan 5 · 9–11 am");
  });

  it("covers today through maxDaysAhead inclusive, and `days` overrides the horizon", () => {
    const all = generateSlots(input());
    // Jan 4 to Jan 18: eleven weekdays with five windows, two Saturdays with two, Sundays closed.
    expect(all).toHaveLength(11 * 5 + 2 * 2);
    expect(all[0].day).toBe("2027-01-04");
    expect(all[all.length - 1].day).toBe("2027-01-18");
    expect(uniqueDays(generateSlots(input({ days: 2 })))).toEqual(["2027-01-04", "2027-01-05", "2027-01-06"]);
    expect(uniqueDays(generateSlots(input({ settings: settings({ maxDaysAhead: 0 }) })))).toEqual(["2027-01-04"]);
  });

  it("offers nothing on a weekday with no hours", () => {
    const sunday = at("2027-01-10T00:00");
    expect(generateSlots(input({ now: sunday, days: 0 }))).toEqual([]);
    const weekdays = generateSlots(input()).map((slot) => DateTime.fromJSDate(slot.start, { zone: NEW_YORK }).weekdayShort);
    expect(weekdays).not.toContain("Sun");
    expect(weekdays).toContain("Sat");
  });

  it("returns the windows in ascending order without duplicates", () => {
    const starts = generateSlots(input()).map((slot) => slot.start.getTime());
    expect(starts).toEqual([...new Set(starts)].sort((a, b) => a - b));
  });
});

describe("generateSlots: window length and step", () => {
  const cases: { name: string; window: number; step: number; open: TimeWindow; expected: string[] }[] = [
    { name: "back to back", window: 120, step: 120, open: { start: "08:00", end: "18:00" }, expected: ["08:00", "10:00", "12:00", "14:00", "16:00"] },
    { name: "overlapping windows every hour", window: 120, step: 60, open: { start: "08:00", end: "12:00" }, expected: ["08:00", "09:00", "10:00"] },
    { name: "half-hour steps", window: 120, step: 30, open: { start: "09:00", end: "11:30" }, expected: ["09:00", "09:30"] },
    { name: "step longer than the window leaves gaps", window: 60, step: 120, open: { start: "08:00", end: "13:00" }, expected: ["08:00", "10:00", "12:00"] },
    { name: "odd sizes", window: 90, step: 45, open: { start: "08:00", end: "11:00" }, expected: ["08:00", "08:45", "09:30"] },
    { name: "hours exactly one window long", window: 120, step: 120, open: { start: "10:00", end: "12:00" }, expected: ["10:00"] },
    { name: "a window must fit entirely", window: 120, step: 120, open: { start: "08:00", end: "11:59" }, expected: ["08:00"] },
    { name: "hours shorter than one window", window: 120, step: 30, open: { start: "08:00", end: "09:30" }, expected: [] },
    { name: "the grid starts at the opening time, not on the hour", window: 60, step: 60, open: { start: "08:20", end: "11:00" }, expected: ["08:20", "09:20"] },
  ];

  it.each(cases)("$name ($window min every $step min)", ({ window, step, open, expected }) => {
    const slots = generateSlots(input({ days: 0, settings: settings({ windowMinutes: window, slotStepMinutes: step, hours: everyDay([open]) }) }));
    expect(clocks(slots)).toEqual(expected);
    for (const slot of slots) expect(minutesLong(slot)).toBe(window);
  });
});

describe("generateSlots: minimum notice", () => {
  const cases: { name: string; now: string; notice: number; first: string | undefined }[] = [
    { name: "a window starting exactly at the notice limit is offered", now: "2027-01-04T05:00:00.000", notice: 3, first: "08:00" },
    { name: "one millisecond inside the notice period is not", now: "2027-01-04T05:00:00.001", notice: 3, first: "10:00" },
    { name: "no notice: a window starting right now is offered", now: "2027-01-04T08:00:00.000", notice: 0, first: "08:00" },
    { name: "no notice: a window that has started is not", now: "2027-01-04T08:00:00.001", notice: 0, first: "10:00" },
    { name: "half an hour of notice, just enough", now: "2027-01-04T07:30", notice: 0.5, first: "08:00" },
    { name: "half an hour of notice, one minute short", now: "2027-01-04T07:31", notice: 0.5, first: "10:00" },
    { name: "after the last window of the day", now: "2027-01-04T16:00:00.001", notice: 0, first: undefined },
  ];

  it.each(cases)("$name", ({ now, notice, first }) => {
    const slots = generateSlots(input({ now: at(now), days: 0, settings: settings({ minNoticeHours: notice }) }));
    expect(clocks(slots)[0]).toBe(first);
  });

  it("pushes the first opening to a later day when the notice is long", () => {
    const slots = generateSlots(input({ now: at("2027-01-04T08:00:00.001"), settings: settings({ minNoticeHours: 48 }) }));
    expect(slots[0].label).toBe("Wed, Jan 6 · 10 am – 12 pm");
  });
});

describe("generateSlots: capacity per window", () => {
  const cases: { name: string; capacity: number; booked: [string, string][]; expected: string[] }[] = [
    { name: "one crew, one booking in a window", capacity: 1, booked: [["10:00", "12:00"]], expected: ["08:00", "12:00", "14:00", "16:00"] },
    { name: "a booking straddling two windows closes both", capacity: 1, booked: [["11:00", "13:00"]], expected: ["08:00", "14:00", "16:00"] },
    { name: "a booking that only touches a window's edge leaves it open", capacity: 1, booked: [["09:00", "10:00"]], expected: ["10:00", "12:00", "14:00", "16:00"] },
    { name: "a single overlapping minute closes the window", capacity: 1, booked: [["09:59", "10:01"]], expected: ["12:00", "14:00", "16:00"] },
    { name: "two crews, one booking", capacity: 2, booked: [["10:00", "12:00"]], expected: ["08:00", "10:00", "12:00", "14:00", "16:00"] },
    { name: "two crews, both booked", capacity: 2, booked: [["10:00", "12:00"], ["10:00", "12:00"]], expected: ["08:00", "12:00", "14:00", "16:00"] },
    { name: "two crews, staggered bookings", capacity: 2, booked: [["10:00", "12:00"], ["11:00", "13:00"]], expected: ["08:00", "12:00", "14:00", "16:00"] },
    { name: "an all-day booking closes the day", capacity: 1, booked: [["08:00", "18:00"]], expected: [] },
    { name: "no crews", capacity: 0, booked: [], expected: [] },
  ];

  it.each(cases)("$name", ({ capacity, booked, expected }) => {
    const taken = booked.map(([from, to]) => busy(`2027-01-04T${from}`, `2027-01-04T${to}`));
    const slots = generateSlots(input({ days: 0, busy: taken, settings: settings({ capacityPerWindow: capacity, maxPerDay: 10 }) }));
    expect(clocks(slots)).toEqual(expected);
  });
});

describe("generateSlots: bookings per day", () => {
  const roomy = { capacityPerWindow: 5 };

  it("closes a day once it holds maxPerDay bookings and leaves other days alone", () => {
    const taken = [busy("2027-01-04T08:00", "2027-01-04T10:00"), busy("2027-01-04T14:00", "2027-01-04T16:00")];
    const full = generateSlots(input({ days: 1, busy: taken, settings: settings({ ...roomy, maxPerDay: 2 }) }));
    expect(uniqueDays(full)).toEqual(["2027-01-05"]);
    expect(full).toHaveLength(5);
    const oneLeft = generateSlots(input({ days: 0, busy: taken, settings: settings({ ...roomy, maxPerDay: 3 }) }));
    expect(oneLeft).toHaveLength(5);
  });

  it("counts a booking on the business's local day, not the UTC day", () => {
    // Monday 8 pm in Honolulu is already Tuesday in UTC.
    const lateMonday = busy("2027-01-04T20:00", "2027-01-04T22:00", HONOLULU);
    expect(lateMonday.startsAt.toISOString().slice(0, 10)).toBe("2027-01-05");
    const slots = generateSlots(input({ timezone: HONOLULU, now: at("2027-01-04T00:00", HONOLULU), days: 1, busy: [lateMonday], settings: settings({ ...roomy, maxPerDay: 1 }) }));
    expect(uniqueDays(slots)).toEqual(["2027-01-05"]);
  });

  it("offers nothing when the daily limit is zero", () => {
    expect(generateSlots(input({ settings: settings({ maxPerDay: 0 }) }))).toEqual([]);
  });
});

describe("generateSlots: time off", () => {
  const cases: { name: string; timeOff: BookingSettings["timeOff"]; expected: string[] }[] = [
    { name: "a range closes both its first and its last day", timeOff: [{ from: "2027-01-05", to: "2027-01-06" }], expected: ["2027-01-04", "2027-01-07", "2027-01-08"] },
    { name: "a single day", timeOff: [{ from: "2027-01-04", to: "2027-01-04", label: "Training" }], expected: ["2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"] },
    { name: "several ranges", timeOff: [{ from: "2027-01-04", to: "2027-01-04" }, { from: "2027-01-07", to: "2027-01-31" }], expected: ["2027-01-05", "2027-01-06"] },
    { name: "dates entered in the wrong order still close the days between", timeOff: [{ from: "2027-01-06", to: "2027-01-05" }], expected: ["2027-01-04", "2027-01-07", "2027-01-08"] },
    { name: "a range that has passed changes nothing", timeOff: [{ from: "2026-12-20", to: "2027-01-03" }], expected: ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"] },
    { name: "an unreadable range is ignored", timeOff: [{ from: "01/05/2027", to: "2027-01-06" }], expected: ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"] },
  ];

  it.each(cases)("$name", ({ timeOff, expected }) => {
    expect(uniqueDays(generateSlots(input({ days: 4, settings: settings({ timeOff }) })))).toEqual(expected);
  });
});

describe("generateSlots: several opening periods in a day", () => {
  const cases: { name: string; open: TimeWindow[]; expected: string[] }[] = [
    { name: "morning and afternoon with a lunch break", open: [{ start: "08:00", end: "12:00" }, { start: "13:00", end: "17:00" }], expected: ["08:00", "10:00", "13:00", "15:00"] },
    { name: "periods listed out of order come back sorted", open: [{ start: "13:00", end: "17:00" }, { start: "08:00", end: "12:00" }], expected: ["08:00", "10:00", "13:00", "15:00"] },
    { name: "overlapping periods do not repeat a window", open: [{ start: "08:00", end: "12:00" }, { start: "10:00", end: "14:00" }], expected: ["08:00", "10:00", "12:00"] },
    { name: "the same period twice", open: [{ start: "08:00", end: "12:00" }, { start: "08:00", end: "12:00" }], expected: ["08:00", "10:00"] },
    { name: "each period has its own grid", open: [{ start: "08:00", end: "12:00" }, { start: "09:00", end: "13:00" }], expected: ["08:00", "09:00", "10:00", "11:00"] },
  ];

  it.each(cases)("$name", ({ open, expected }) => {
    expect(clocks(generateSlots(input({ days: 0, settings: settings({ hours: everyDay(open) }) })))).toEqual(expected);
  });
});

describe("generateSlots: daylight-saving changes", () => {
  const overnight = (end: string) => settings({ windowMinutes: 60, slotStepMinutes: 30, hours: hoursOn({ sun: [{ start: "00:00", end }] }) });

  it("skips the hour that does not exist on the spring-forward day (New York)", () => {
    const slots = generateSlots(input({ now: at("2027-03-13T12:00"), days: 1, settings: overnight("06:00") }));
    expect(clocks(slots)).toEqual(["00:00", "00:30", "01:00", "01:30", "03:00", "03:30", "04:00", "04:30", "05:00"]);
    // 01:30 EST is followed directly by 03:00 EDT, half an hour of real time later.
    expect(utc(slots).slice(3, 5)).toEqual(["2027-03-14T06:30:00.000Z", "2027-03-14T07:00:00.000Z"]);
    // A window that ends inside the missing hour still lasts its full hour and says when it really ends.
    for (const slot of slots) expect(minutesLong(slot)).toBe(60);
    expect(slots[3].label).toBe("Sun, Mar 14 · 1:30–3:30 am");
  });

  it("does not move a window out of the missing hour to a time that was never offered", () => {
    const sunday = (open: TimeWindow, step: number) =>
      generateSlots(input({ now: at("2027-03-13T12:00"), days: 1, settings: settings({ windowMinutes: 60, slotStepMinutes: step, hours: hoursOn({ sun: [open] }) }) }));
    // 02:00 and 02:45 do not exist; shifting them an hour would invent 03:00 and 03:45, which are off this grid.
    expect(clocks(sunday({ start: "02:00", end: "05:30" }, 45))).toEqual(["03:30", "04:15"]);
    expect(sunday({ start: "02:00", end: "03:00" }, 60)).toEqual([]);
    const base = input({ now: at("2027-03-13T12:00"), days: 1, settings: settings({ windowMinutes: 60, slotStepMinutes: 45, hours: hoursOn({ sun: [{ start: "02:00", end: "05:30" }] }) }) });
    expect(isSlotAvailable(base, new Date("2027-03-14T07:00:00.000Z"))).toBeNull();
    expect(isSlotAvailable(base, new Date("2027-03-14T07:30:00.000Z"))).not.toBeNull();
  });

  it("offers each window of the repeated hour once on the fall-back day (New York)", () => {
    const base = input({ now: at("2027-11-06T12:00"), days: 1, settings: overnight("04:00") });
    const slots = generateSlots(base);
    expect(clocks(slots)).toEqual(["00:00", "00:30", "01:00", "01:30", "02:00", "02:30", "03:00"]);
    expect(utc(slots)).toEqual([
      "2027-11-07T04:00:00.000Z",
      "2027-11-07T04:30:00.000Z",
      // 01:00 and 01:30 are the first (daylight time) pass through the repeated hour.
      "2027-11-07T05:00:00.000Z",
      "2027-11-07T05:30:00.000Z",
      "2027-11-07T07:00:00.000Z",
      "2027-11-07T07:30:00.000Z",
      "2027-11-07T08:00:00.000Z",
    ]);
    // Windows keep their clock times, so the two that span the repeat last an hour longer.
    expect(slots.map(minutesLong)).toEqual([60, 60, 120, 120, 60, 60, 60]);
    expect(slots.map((slot) => slot.timeLabel)).toEqual(["12–1 am", "12:30–1:30 am", "1–2 am", "1:30–2:30 am", "2–3 am", "2:30–3:30 am", "3–4 am"]);

    expect(isSlotAvailable(base, new Date("2027-11-07T05:00:00.000Z"))).toEqual(slots[2]);
    // The second pass through 01:00 (standard time) is not a separate window.
    expect(isSlotAvailable(base, new Date("2027-11-07T06:00:00.000Z"))).toBeNull();
  });

  it("applies bookings made during the repeated hour to the windows that really overlap them", () => {
    const duringRepeat: Busy = { startsAt: new Date("2027-11-07T05:30:00.000Z"), endsAt: new Date("2027-11-07T06:30:00.000Z") };
    const slots = generateSlots(input({ now: at("2027-11-06T12:00"), days: 1, busy: [duringRepeat], settings: overnight("04:00") }));
    expect(clocks(slots)).toEqual(["00:00", "00:30", "02:00", "02:30", "03:00"]);
  });

  it("keeps working hours at the same clock time on both sides of a change", () => {
    const eightAm = (now: string) => generateSlots(input({ now: at(now), days: 0 }))[0].start.toISOString();
    expect(eightAm("2027-03-12T00:00")).toBe("2027-03-12T13:00:00.000Z");
    expect(eightAm("2027-03-15T00:00")).toBe("2027-03-15T12:00:00.000Z");
    expect(eightAm("2027-11-05T00:00")).toBe("2027-11-05T12:00:00.000Z");
    expect(eightAm("2027-11-08T00:00")).toBe("2027-11-08T13:00:00.000Z");
  });

  it("spans a change inside the booking horizon without shifting later days", () => {
    const slots = generateSlots(input({ now: at("2027-03-10T00:00"), days: 7 }));
    expect(uniqueDays(slots)).toEqual(["2027-03-10", "2027-03-11", "2027-03-12", "2027-03-13", "2027-03-15", "2027-03-16", "2027-03-17"]);
    for (const slot of slots) {
      expect(["08:00", "09:00", "10:00", "11:00", "12:00", "14:00", "16:00"]).toContain(clock(slot.start, NEW_YORK));
      expect(minutesLong(slot)).toBe(120);
    }
  });

  it("has no missing or repeated hour where clocks never change (Phoenix)", () => {
    const spring = generateSlots(input({ timezone: PHOENIX, now: at("2027-03-13T12:00", PHOENIX), days: 1, settings: overnight("06:00") }));
    expect(clocks(spring, PHOENIX)).toEqual(["00:00", "00:30", "01:00", "01:30", "02:00", "02:30", "03:00", "03:30", "04:00", "04:30", "05:00"]);
    expect(spring[0].start.toISOString()).toBe("2027-03-14T07:00:00.000Z");

    const autumn = generateSlots(input({ timezone: PHOENIX, now: at("2027-11-06T12:00", PHOENIX), days: 1, settings: overnight("04:00") }));
    expect(utc(autumn)).toEqual([0, 30, 60, 90, 120, 150, 180].map((minutes) => new Date(Date.UTC(2027, 10, 7, 7, minutes)).toISOString()));
    expect(autumn.map(minutesLong)).toEqual([60, 60, 60, 60, 60, 60, 60]);
  });

  it("handles zones ahead of UTC the same way (Berlin)", () => {
    const hourly = (open: TimeWindow) => settings({ windowMinutes: 60, slotStepMinutes: 60, hours: hoursOn({ sun: [open] }) });
    const spring = generateSlots(input({ timezone: BERLIN, now: at("2027-03-27T12:00", BERLIN), days: 1, settings: hourly({ start: "00:00", end: "05:00" }) }));
    expect(clocks(spring, BERLIN)).toEqual(["00:00", "01:00", "03:00", "04:00"]);
    expect(utc(spring)).toEqual(["2027-03-27T23:00:00.000Z", "2027-03-28T00:00:00.000Z", "2027-03-28T01:00:00.000Z", "2027-03-28T02:00:00.000Z"]);

    const autumn = generateSlots(input({ timezone: BERLIN, now: at("2027-10-30T12:00", BERLIN), days: 1, settings: hourly({ start: "01:00", end: "04:00" }) }));
    expect(clocks(autumn, BERLIN)).toEqual(["01:00", "02:00", "03:00"]);
    expect(utc(autumn)).toEqual(["2027-10-30T23:00:00.000Z", "2027-10-31T00:00:00.000Z", "2027-10-31T02:00:00.000Z"]);
  });
});

describe("generateSlots: the local day is not the UTC day", () => {
  // 08:30 UTC on Tuesday Jan 5 is 22:30 on Monday Jan 4 in Honolulu.
  const now = new Date("2027-01-05T08:30:00.000Z");

  it("treats the business's Monday evening as today", () => {
    const evening = settings({ windowMinutes: 60, slotStepMinutes: 30, hours: everyDay([{ start: "20:00", end: "00:00" }]) });
    const slots = generateSlots(input({ timezone: HONOLULU, now, days: 0, settings: evening }));
    expect(slots.map((slot) => slot.label)).toEqual(["Mon, Jan 4 · 10:30–11:30 pm", "Mon, Jan 4 · 11 pm – 12 am"]);
    expect(uniqueDays(slots)).toEqual(["2027-01-04"]);
    expect(utc(slots)).toEqual(["2027-01-05T08:30:00.000Z", "2027-01-05T09:00:00.000Z"]);
    expect(slots[1].end.toISOString()).toBe("2027-01-05T10:00:00.000Z");
  });

  it("counts days ahead and time off on the local calendar", () => {
    const base = { timezone: HONOLULU, now };
    expect(generateSlots(input({ ...base, days: 0 }))).toEqual([]);
    const tomorrow = generateSlots(input({ ...base, days: 1, settings: settings({ minNoticeHours: 3 }) }));
    expect(tomorrow[0]).toMatchObject({ day: "2027-01-05", label: "Tue, Jan 5 · 8–10 am", start: new Date("2027-01-05T18:00:00.000Z") });
    expect(uniqueDays(tomorrow)).toEqual(["2027-01-05"]);
    // Time off on the UTC date of `now` (Jan 5) closes local Tuesday, not local Monday.
    const off = settings({ timeOff: [{ from: "2027-01-05", to: "2027-01-05" }] });
    expect(uniqueDays(generateSlots(input({ ...base, days: 2, settings: off })))).toEqual(["2027-01-06"]);
  });
});

describe("generateSlots: around midnight", () => {
  it("at 23:59 offers nothing more today and starts with tomorrow morning", () => {
    const now = at("2027-01-04T23:59");
    expect(generateSlots(input({ now, days: 0 }))).toEqual([]);
    const withTomorrow = generateSlots(input({ now, days: 1 }));
    expect(uniqueDays(withTomorrow)).toEqual(["2027-01-05"]);
    expect(withTomorrow[0].label).toBe("Tue, Jan 5 · 8–10 am");
    expect(generateSlots(input({ now, days: 1, settings: settings({ minNoticeHours: 3 }) }))[0].label).toBe("Tue, Jan 5 · 8–10 am");
    // Notice that reaches past tomorrow's first windows removes exactly those.
    expect(generateSlots(input({ now, days: 1, settings: settings({ minNoticeHours: 10 }) }))[0].label).toBe("Tue, Jan 5 · 10 am – 12 pm");
  });

  it.each(["00:00", "24:00"])("reads an end of %s as the midnight that closes the day", (end) => {
    const late = settings({ windowMinutes: 60, slotStepMinutes: 30, hours: hoursOn({ mon: [{ start: "22:00", end }] }) });
    const slots = generateSlots(input({ now: at("2027-01-04T22:59:59.999"), days: 1, settings: late }));
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({ day: "2027-01-04", label: "Mon, Jan 4 · 11 pm – 12 am", end: new Date("2027-01-05T05:00:00.000Z") });
    expect(generateSlots(input({ now: at("2027-01-04T23:00:00.001"), days: 1, settings: late }))).toEqual([]);
  });

  it("lets a booking that crosses midnight close windows on both days", () => {
    const hours = hoursOn({ mon: [{ start: "22:00", end: "00:00" }], tue: [{ start: "00:00", end: "02:00" }] });
    const overnight = busy("2027-01-04T23:30", "2027-01-05T00:30");
    const slots = generateSlots(input({ days: 1, busy: [overnight], settings: settings({ windowMinutes: 60, slotStepMinutes: 60, hours }) }));
    expect(slots.map((slot) => slot.label)).toEqual(["Mon, Jan 4 · 10–11 pm", "Tue, Jan 5 · 1–2 am"]);
  });
});

describe("generateSlots: settings that cannot be trusted", () => {
  const corrupt = (value: unknown) => value as BookingSettings;
  const withHours = (hours: unknown) => corrupt({ ...settings(), hours });

  it("falls back to US Eastern for an unknown time zone", () => {
    const eastern = generateSlots(input());
    expect(eastern.length).toBeGreaterThan(0);
    for (const timezone of ["Mars/Olympus_Mons", "", "not a zone"]) {
      expect(generateSlots(input({ timezone }))).toEqual(eastern);
    }
    expect(generateSlots(input({ timezone: undefined as unknown as string }))).toEqual(eastern);
  });

  const unusable: { name: string; window: unknown }[] = [
    { name: "end before start", window: { start: "18:00", end: "08:00" } },
    { name: "end equal to start", window: { start: "09:00", end: "09:00" } },
    { name: "words instead of a time", window: { start: "8am", end: "noon" } },
    { name: "an hour that does not exist", window: { start: "08:00", end: "25:00" } },
    { name: "a minute that does not exist", window: { start: "08:60", end: "12:00" } },
    { name: "missing leading zero", window: { start: "8:00", end: "12:00" } },
    { name: "numbers instead of strings", window: { start: 800, end: 1200 } },
    { name: "empty strings", window: { start: "", end: "" } },
    { name: "a missing end", window: { start: "08:00" } },
    { name: "null", window: null },
  ];

  it.each(unusable)("ignores opening hours with $name and keeps the valid ones", ({ window }) => {
    expect(generateSlots(input({ days: 0, settings: withHours(everyDay([window as TimeWindow])) }))).toEqual([]);
    const mixed = everyDay([window as TimeWindow, { start: "13:00", end: "17:00" }]);
    expect(clocks(generateSlots(input({ days: 0, settings: withHours(mixed) })))).toEqual(["13:00", "15:00"]);
  });

  const steps: { name: string; step: unknown; expected: string[] }[] = [
    { name: "zero", step: 0, expected: ["08:00", "10:00"] },
    { name: "negative", step: -30, expected: ["08:00", "10:00"] },
    { name: "NaN", step: Number.NaN, expected: ["08:00", "10:00"] },
    { name: "missing", step: undefined, expected: ["08:00", "10:00"] },
    { name: "a string", step: "30", expected: ["08:00", "10:00"] },
    { name: "one minute, raised to the five-minute floor", step: 1, expected: ["08:00", "08:05", "08:10"] },
  ];

  it.each(steps)("lays windows end to end when the step is $name", ({ step, expected }) => {
    const hours = everyDay([{ start: "08:00", end: step === 1 ? "10:10" : "12:00" }]);
    expect(clocks(generateSlots(input({ days: 0, settings: corrupt({ ...settings({ hours }), slotStepMinutes: step }) })))).toEqual(expected);
  });

  it.each([0, -120, Number.NaN, Number.POSITIVE_INFINITY, undefined, "120"])("uses the default two-hour window when the length is %s", (windowMinutes) => {
    const slots = generateSlots(input({ days: 0, settings: corrupt({ ...settings(), windowMinutes, slotStepMinutes: 120 }) }));
    expect(slots.map((slot) => slot.timeLabel)).toEqual(["8–10 am", "10 am – 12 pm", "12–2 pm", "2–4 pm", "4–6 pm"]);
  });

  it("reads other missing numbers as the defaults of a new business", () => {
    const defaults = defaultSettings().booking;
    const stripped = corrupt({ hours: defaults.hours });
    const now = at("2027-01-04T06:00");
    expect(generateSlots(input({ now, settings: stripped }))).toEqual(generateSlots(input({ now, settings: defaults })));
    // The default three hours of notice applies: 08:00 is too soon at 06:00.
    expect(clocks(generateSlots(input({ now, settings: stripped })))[0]).toBe("10:00");
  });

  it("treats negative limits as zero", () => {
    expect(generateSlots(input({ settings: settings({ capacityPerWindow: -1 }) }))).toEqual([]);
    expect(generateSlots(input({ settings: settings({ maxPerDay: -3 }) }))).toEqual([]);
    expect(clocks(generateSlots(input({ now: at("2027-01-04T08:00"), days: 0, settings: settings({ minNoticeHours: -5 }) })))[0]).toBe("08:00");
    expect(uniqueDays(generateSlots(input({ settings: settings({ maxDaysAhead: -4 }) })))).toEqual(["2027-01-04"]);
    expect(uniqueDays(generateSlots(input({ days: -1 })))).toEqual(["2027-01-04"]);
  });

  it("caps an absurd horizon at about a year", () => {
    const slots = generateSlots(input({ settings: settings({ maxDaysAhead: 1e9 }) }));
    expect(slots[slots.length - 1].day).toBe("2028-01-05");
    expect(generateSlots(input({ days: Number.NaN }))).toEqual(generateSlots(input()));
  });

  const shapes: { name: string; value: unknown }[] = [
    { name: "null settings", value: null },
    { name: "a string", value: "settings" },
    { name: "an empty object", value: {} },
    { name: "hours as an array", value: { ...settings(), hours: [] } },
    { name: "hours as null", value: { ...settings(), hours: null } },
    { name: "a weekday that is not a list", value: { ...settings(), hours: { mon: "08:00-18:00" } } },
  ];

  it.each(shapes)("returns no windows for $name instead of throwing", ({ value }) => {
    expect(generateSlots(input({ settings: corrupt(value) }))).toEqual([]);
    expect(isSlotAvailable(input({ settings: corrupt(value) }), at("2027-01-04T08:00"))).toBeNull();
    expect(nextOpenSlot(input({ settings: corrupt(value) }))).toBeNull();
  });

  it("ignores time off and bookings it cannot read", () => {
    const expected = generateSlots(input({ days: 0 }));
    for (const timeOff of [null, "2027-01-04", [null, 7, { from: "2027-01-04" }, { from: 20270104, to: 20270104 }]]) {
      expect(generateSlots(input({ days: 0, settings: corrupt({ ...settings(), timeOff }) }))).toEqual(expected);
    }
    const unreadable = [
      { startsAt: new Date(Number.NaN), endsAt: at("2027-01-04T12:00") },
      { startsAt: at("2027-01-04T12:00"), endsAt: at("2027-01-04T10:00") },
      { startsAt: "2027-01-04T10:00", endsAt: "2027-01-04T12:00" },
      null,
    ] as unknown as Busy[];
    expect(generateSlots(input({ days: 0, busy: unreadable }))).toEqual(expected);
    expect(generateSlots(input({ days: 0, busy: null as unknown as Busy[] }))).toEqual(expected);
  });

  it("returns nothing when the current time is not a date", () => {
    expect(generateSlots(input({ now: new Date(Number.NaN) }))).toEqual([]);
    expect(nextOpenSlot(input({ now: new Date(Number.NaN) }))).toBeNull();
  });
});

describe("isSlotAvailable", () => {
  const scenario = input({
    now: at("2027-01-04T09:15"),
    settings: settings({ minNoticeHours: 2, slotStepMinutes: 60, capacityPerWindow: 2, maxPerDay: 3, timeOff: [{ from: "2027-01-07", to: "2027-01-08" }] }),
    busy: [
      busy("2027-01-05T10:00", "2027-01-05T12:00"),
      busy("2027-01-05T11:00", "2027-01-05T13:00"),
      busy("2027-01-06T08:00", "2027-01-06T10:00"),
      busy("2027-01-06T12:00", "2027-01-06T14:00"),
      busy("2027-01-06T16:00", "2027-01-06T18:00"),
    ],
  });
  const slots = generateSlots(scenario);

  it("returns the same slot generateSlots produced, for every generated slot", () => {
    expect(slots.length).toBeGreaterThan(20);
    for (const slot of slots) expect(isSlotAvailable(scenario, slot.start)).toEqual(slot);
  });

  it("rejects times that are off the grid", () => {
    for (const slot of slots) {
      for (const offsetMs of [1, -1, 1000, 15 * 60_000, -30 * 60_000]) {
        expect(isSlotAvailable(scenario, new Date(slot.start.getTime() + offsetMs))).toBeNull();
      }
    }
  });

  const refused: { name: string; start: string }[] = [
    { name: "inside the notice period", start: "2027-01-04T11:00" },
    { name: "already past", start: "2027-01-04T08:00" },
    { name: "a window that is full", start: "2027-01-05T11:00" },
    { name: "a day that reached its daily limit", start: "2027-01-06T10:00" },
    { name: "a day off", start: "2027-01-07T10:00" },
    { name: "a closed weekday", start: "2027-01-10T10:00" },
    { name: "outside opening hours", start: "2027-01-05T06:00" },
    { name: "a window that would run past closing", start: "2027-01-05T17:00" },
    { name: "beyond the booking horizon", start: "2027-01-19T10:00" },
    { name: "before today", start: "2027-01-01T10:00" },
  ];

  it.each(refused)("rejects $name", ({ start }) => {
    expect(isSlotAvailable(scenario, at(start))).toBeNull();
  });

  it("accepts the neighbours of those refusals, so each refusal is for the stated reason", () => {
    for (const start of ["2027-01-04T12:00", "2027-01-05T09:00", "2027-01-05T12:00", "2027-01-05T16:00", "2027-01-09T10:00", "2027-01-18T10:00"]) {
      expect(isSlotAvailable(scenario, at(start)), start).not.toBeNull();
    }
  });

  it("rejects dates that are invalid or far out of range", () => {
    expect(isSlotAvailable(scenario, new Date(Number.NaN))).toBeNull();
    expect(isSlotAvailable(scenario, new Date(8.64e15))).toBeNull();
    expect(isSlotAvailable(scenario, new Date(-8.64e15))).toBeNull();
  });

  it("frees a window again when the booking that filled it is left out", () => {
    const taken = busy("2027-01-05T10:00", "2027-01-05T12:00");
    const tight = settings({ capacityPerWindow: 1 });
    expect(isSlotAvailable(input({ settings: tight, busy: [taken] }), taken.startsAt)).toBeNull();
    expect(isSlotAvailable(input({ settings: tight, busy: [] }), taken.startsAt)).toMatchObject({ start: taken.startsAt, end: taken.endsAt });
  });
});

describe("nextOpenSlot", () => {
  // Friday 5 pm with three hours of notice: the next opening is Saturday 9 am, 16 hours away.
  const friday = input({ now: at("2027-01-08T17:00"), settings: settings({ minNoticeHours: 3 }) });

  it("is the first slot generateSlots would return", () => {
    expect(nextOpenSlot(friday)).toEqual(generateSlots(friday)[0]);
    expect(nextOpenSlot(friday)?.label).toBe("Sat, Jan 9 · 9–11 am");
  });

  it("applies the time limit inclusively", () => {
    expect(nextOpenSlot(friday, 48)?.label).toBe("Sat, Jan 9 · 9–11 am");
    expect(nextOpenSlot(friday, 16)?.label).toBe("Sat, Jan 9 · 9–11 am");
    expect(nextOpenSlot(friday, 15.99)).toBeNull();
  });

  it("is null within 48 hours when the weekend is closed, though a later slot exists", () => {
    const closedSaturday = input({ ...friday, settings: settings({ minNoticeHours: 3, timeOff: [{ from: "2027-01-09", to: "2027-01-09" }] }) });
    expect(nextOpenSlot(closedSaturday, 48)).toBeNull();
    expect(nextOpenSlot(closedSaturday)?.label).toBe("Mon, Jan 11 · 8–10 am");
  });

  it("is null when nothing is bookable at all", () => {
    expect(nextOpenSlot(input({ settings: settings({ hours: hoursOn({}) }) }))).toBeNull();
  });
});

describe("quickPicks", () => {
  const labels = (slots: Slot[]) => slots.map((slot) => slot.label);

  it("takes the soonest openings but at most two from one day", () => {
    const slots = generateSlots(input());
    expect(labels(quickPicks(slots))).toEqual(["Mon, Jan 4 · 8–10 am", "Mon, Jan 4 · 10 am – 12 pm", "Tue, Jan 5 · 8–10 am"]);
    expect(labels(quickPicks(slots, 5))).toEqual([
      "Mon, Jan 4 · 8–10 am",
      "Mon, Jan 4 · 10 am – 12 pm",
      "Tue, Jan 5 · 8–10 am",
      "Tue, Jan 5 · 10 am – 12 pm",
      "Wed, Jan 6 · 8–10 am",
    ]);
  });

  it("uses one remaining window today and moves on to the next day", () => {
    const slots = generateSlots(input({ now: at("2027-01-04T15:30") }));
    expect(labels(quickPicks(slots))).toEqual(["Mon, Jan 4 · 4–6 pm", "Tue, Jan 5 · 8–10 am", "Tue, Jan 5 · 10 am – 12 pm"]);
  });

  it("does not offer overlapping windows of one day while other times exist", () => {
    const slots = generateSlots(input({ settings: settings({ slotStepMinutes: 30 }) }));
    expect(clocks(slots).slice(0, 5)).toEqual(["08:00", "08:30", "09:00", "09:30", "10:00"]);
    expect(labels(quickPicks(slots))).toEqual(["Mon, Jan 4 · 8–10 am", "Mon, Jan 4 · 10 am – 12 pm", "Tue, Jan 5 · 8–10 am"]);
  });

  it("fills up from a single day when it is the only one with openings", () => {
    const oneDay = generateSlots(input({ days: 0 }));
    expect(labels(quickPicks(oneDay))).toEqual(["Mon, Jan 4 · 8–10 am", "Mon, Jan 4 · 10 am – 12 pm", "Mon, Jan 4 · 12–2 pm"]);
    const overlappingOnly = generateSlots(input({ days: 0, settings: settings({ slotStepMinutes: 30, hours: everyDay([{ start: "08:00", end: "11:00" }]) }) }));
    expect(labels(quickPicks(overlappingOnly))).toEqual(["Mon, Jan 4 · 8–10 am", "Mon, Jan 4 · 8:30–10:30 am", "Mon, Jan 4 · 9–11 am"]);
  });

  it("returns what exists when there are fewer slots than asked for", () => {
    const two = generateSlots(input({ now: at("2027-01-09T00:00"), days: 0 }));
    expect(two).toHaveLength(2);
    expect(quickPicks(two, 3)).toEqual(two);
    expect(quickPicks([], 3)).toEqual([]);
    expect(quickPicks(two, 0)).toEqual([]);
    expect(quickPicks(two, -2)).toEqual([]);
    expect(quickPicks(two, Number.NaN)).toEqual([]);
  });

  it("sorts its result and leaves the input untouched", () => {
    const slots = generateSlots(input({ days: 3 }));
    const shuffled = [...slots].reverse();
    const snapshot = [...shuffled];
    expect(quickPicks(shuffled)).toEqual(quickPicks(slots));
    expect(shuffled).toEqual(snapshot);
  });
});

describe("groupByDay", () => {
  it("groups slots into local days in order, losing none", () => {
    const slots = generateSlots(input({ days: 6 }));
    const groups = groupByDay(slots);
    expect(groups.map((group) => group.day)).toEqual(["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"]);
    expect(groups.map((group) => group.slots.length)).toEqual([5, 5, 5, 5, 5, 2]);
    expect(groups[5].dayLabel).toBe("Sat, Jan 9");
    expect(groups.flatMap((group) => group.slots)).toEqual(slots);
    for (const group of groups) for (const slot of group.slots) expect(slot.day).toBe(group.day);
  });

  it("groups by the business's day even when it differs from the UTC day", () => {
    const evening = settings({ windowMinutes: 60, slotStepMinutes: 60, hours: everyDay([{ start: "21:00", end: "00:00" }]) });
    const slots = generateSlots(input({ timezone: HONOLULU, now: at("2027-01-04T00:00", HONOLULU), days: 1, settings: evening }));
    expect(groupByDay(slots).map((group) => [group.dayLabel, group.slots.length])).toEqual([["Mon, Jan 4", 3], ["Tue, Jan 5", 3]]);
  });

  it("sorts unsorted input and handles none", () => {
    const slots = generateSlots(input({ days: 2 }));
    expect(groupByDay([...slots].reverse())).toEqual(groupByDay(slots));
    expect(groupByDay([])).toEqual([]);
  });
});

// ───────────────────────────── Randomised checks ─────────────────────────────

/** Small seeded generator (mulberry32) so a failing scenario can be replayed by its number. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Scenario {
  input: SlotInput;
  zone: string;
}

const hhmm = (minute: number) => `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/**
 * A random business: zone, opening hours, limits, time off and bookings, seen
 * at a random moment of 2027 that lands near a clock change a third of the time.
 * `earliest`/`latest` bound the opening hours in minutes after midnight.
 */
function randomScenario(seed: number, earliest: number, latest: number): Scenario {
  const random = seeded(seed);
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)];

  const zone = pick(TIMEZONES).id;
  const nearChange = random() < 0.35;
  const changeDay = DateTime.fromISO(pick(["2027-03-14", "2027-11-07"]), { zone });
  const anchor = nearChange ? changeDay.minus({ days: int(0, 4) }).toMillis() : Date.UTC(2027, 0, 1) + int(0, 364) * 86_400_000;
  const now = new Date(anchor + int(0, 86_399_999));
  const maxDaysAhead = nearChange ? int(4, 9) : int(0, 9);

  const hours = hoursOn({});
  for (const weekday of WEEKDAYS) {
    hours[weekday] = Array.from({ length: int(0, 2) }, () => {
      const start = earliest + 15 * int(0, (latest - earliest) / 15 - 2);
      const end = Math.min(latest, start + 30 * int(1, 16));
      return { start: hhmm(start), end: hhmm(end) };
    });
  }
  // Both changes fall on a Sunday at 2 am: open those small hours so windows start, end and sit across the change.
  if (nearChange && earliest === 0) hours.sun.push({ start: hhmm(15 * int(0, 6)), end: hhmm(240 + 30 * int(0, 4)) });

  const today = DateTime.fromJSDate(now, { zone }).startOf("day");
  const timeOff = Array.from({ length: int(0, 2) }, () => {
    const from = today.plus({ days: int(0, maxDaysAhead + 1) });
    return { from: from.toISODate() ?? "", to: from.plus({ days: int(0, 2) }).toISODate() ?? "" };
  });

  const bookings: Busy[] = Array.from({ length: int(0, 14) }, () => {
    const startMs = Math.floor((now.getTime() + random() * (maxDaysAhead + 2) * 86_400_000) / 900_000) * 900_000;
    return { startsAt: new Date(startMs), endsAt: new Date(startMs + pick([30, 60, 120, 180, 240]) * 60_000) };
  });

  const booking = settings({
    windowMinutes: pick([30, 60, 90, 120, 180]),
    slotStepMinutes: pick([15, 30, 45, 60, 120]),
    capacityPerWindow: int(1, 3),
    maxPerDay: int(1, 4),
    minNoticeHours: pick([0, 0.5, 3, 24, 48]),
    maxDaysAhead,
    hours,
    timeOff,
  });
  return { zone, input: { settings: booking, timezone: zone, now, busy: bookings } };
}

const WEEKDAY_BY_LUXON: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const minuteOfDay = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const closingMinute = (window: TimeWindow) => (window.end === "00:00" ? 1440 : minuteOfDay(window.end));

/** Every rule a returned slot breaks, judged from its instants alone with Luxon as the clock. */
function violations({ input: given, zone }: Scenario, slots: Slot[]): string[] {
  const rules = given.settings;
  const problems: string[] = [];
  const today = DateTime.fromJSDate(given.now, { zone });
  const lastDay = today.plus({ days: rules.maxDaysAhead }).toISODate() ?? "";
  const dayOf = (date: Date) => DateTime.fromJSDate(date, { zone }).toISODate();

  slots.forEach((slot, index) => {
    const report = (problem: string) => problems.push(`${slot.start.toISOString()} (${slot.label}): ${problem}`);
    const start = DateTime.fromJSDate(slot.start, { zone });
    const end = DateTime.fromJSDate(slot.end, { zone });
    const minute = start.hour * 60 + start.minute;

    if (index > 0 && slots[index - 1].start.getTime() >= slot.start.getTime()) report("not after the previous slot");
    if (start.toISODate() !== slot.day) report(`day ${slot.day} is not its local date`);
    if (slot.day < (today.toISODate() ?? "") || slot.day > lastDay) report("outside the booking horizon");
    if (slot.start.getTime() < given.now.getTime() + rules.minNoticeHours * HOUR_MS) report("inside the notice period");
    if (rules.timeOff.some((range) => slot.day >= range.from && slot.day <= range.to)) report("on a day off");

    const overlapping = given.busy.filter((b) => b.startsAt.getTime() < slot.end.getTime() && b.endsAt.getTime() > slot.start.getTime()).length;
    if (overlapping >= rules.capacityPerWindow) report(`${overlapping} overlapping bookings`);
    const sameDay = given.busy.filter((b) => dayOf(b.startsAt) === slot.day).length;
    if (sameDay >= rules.maxPerDay) report(`${sameDay} bookings that day`);

    const onGrid = rules.hours[WEEKDAY_BY_LUXON[start.weekday - 1]].some((window) => {
      const opens = minuteOfDay(window.start);
      return minute >= opens && (minute - opens) % rules.slotStepMinutes === 0 && minute + rules.windowMinutes <= closingMinute(window);
    });
    if (!onGrid) report("not on the grid of that day's opening hours");

    // The end shows the clock time one window later, unless that time is skipped by a spring-forward change.
    const endsOnTheClock = end.hour * 60 + end.minute === (minute + rules.windowMinutes) % 1440;
    const lastsTheWindow = slot.end.getTime() - slot.start.getTime() === rules.windowMinutes * 60_000;
    if (!endsOnTheClock && !lastsTheWindow) report(`ends at ${end.toFormat("HH:mm")}`);
    if (slot.end.getTime() <= slot.start.getTime()) report("does not end after it starts");
  });
  return problems;
}

/** A clock reading on a local day; 1440 minutes is midnight at the start of the next day. */
function wallClock(day: DateTime, minute: number): DateTime {
  return day.plus({ days: Math.floor(minute / 1440) }).set({ hour: Math.floor((minute % 1440) / 60), minute: minute % 60 });
}

/**
 * Independent enumeration with Luxon's calendar arithmetic. Only valid when
 * no opening hour touches a clock change, which the caller guarantees by
 * keeping hours between 05:00 and midnight in US zones.
 */
function expectedStarts({ input: given, zone }: Scenario): string[] {
  const rules = given.settings;
  const today = DateTime.fromJSDate(given.now, { zone }).startOf("day");
  const starts = new Set<number>();
  for (let offset = 0; offset <= rules.maxDaysAhead; offset++) {
    const day = today.plus({ days: offset });
    const iso = day.toISODate() ?? "";
    if (rules.timeOff.some((range) => iso >= range.from && iso <= range.to)) continue;
    if (given.busy.filter((b) => DateTime.fromJSDate(b.startsAt, { zone }).toISODate() === iso).length >= rules.maxPerDay) continue;
    for (const window of rules.hours[WEEKDAY_BY_LUXON[day.weekday - 1]]) {
      for (let minute = minuteOfDay(window.start); minute + rules.windowMinutes <= closingMinute(window); minute += rules.slotStepMinutes) {
        const start = wallClock(day, minute);
        const end = wallClock(day, minute + rules.windowMinutes);
        if (start.toMillis() < given.now.getTime() + rules.minNoticeHours * HOUR_MS) continue;
        const overlapping = given.busy.filter((b) => b.startsAt.getTime() < end.toMillis() && b.endsAt.getTime() > start.toMillis()).length;
        if (overlapping < rules.capacityPerWindow) starts.add(start.toMillis());
      }
    }
  }
  return [...starts].sort((a, b) => a - b).map((ms) => new Date(ms).toISOString());
}

describe("generateSlots: randomised scenarios", () => {
  const SCENARIOS = 400;

  it("never returns a slot that breaks a rule, whatever the hours, zone, bookings and time of year", () => {
    let slotsChecked = 0;
    let acrossRepeatedHour = 0;
    let endingInMissingHour = 0;
    for (let seed = 1; seed <= SCENARIOS; seed++) {
      // Opening hours anywhere in the day, including the small hours where clocks change.
      const scenario = randomScenario(seed, 0, 1440);
      const slots = generateSlots(scenario.input);
      expect(violations(scenario, slots), `scenario ${seed}`).toEqual([]);
      slotsChecked += slots.length;
      for (const slot of slots) {
        if (minutesLong(slot) > scenario.input.settings.windowMinutes) acrossRepeatedHour++;
        const shown = (date: Date) => DateTime.fromJSDate(date, { zone: scenario.zone });
        const clockEnd = (shown(slot.start).hour * 60 + shown(slot.start).minute + scenario.input.settings.windowMinutes) % 1440;
        if (shown(slot.end).hour * 60 + shown(slot.end).minute !== clockEnd) endingInMissingHour++;
      }
    }
    // Guards against the check passing because the scenarios never reach the hard cases.
    expect(slotsChecked).toBeGreaterThan(SCENARIOS * 10);
    expect(acrossRepeatedHour).toBeGreaterThan(10);
    expect(endingInMissingHour).toBeGreaterThan(10);
  });

  it("returns exactly the windows an independent enumeration finds", () => {
    for (let seed = 1; seed <= SCENARIOS; seed++) {
      const scenario = randomScenario(seed + 10_000, 300, 1440);
      expect(utc(generateSlots(scenario.input)), `scenario ${seed}`).toEqual(expectedStarts(scenario));
    }
  });

  it("isSlotAvailable accepts exactly the generated starts", () => {
    for (let seed = 1; seed <= 120; seed++) {
      const scenario = randomScenario(seed + 20_000, 0, 1440);
      const slots = generateSlots(scenario.input);
      const offered = new Set(slots.map((slot) => slot.start.getTime()));
      for (const slot of slots) expect(isSlotAvailable(scenario.input, slot.start), `scenario ${seed}`).toEqual(slot);

      // Probe quarter-hour instants across the horizon: on the grid or not, the two functions must agree.
      const random = seeded(seed);
      const span = (scenario.input.settings.maxDaysAhead + 2) * 86_400_000;
      for (let probe = 0; probe < 40; probe++) {
        const instant = Math.floor((scenario.input.now.getTime() - 86_400_000 + random() * span) / 900_000) * 900_000;
        const answer = isSlotAvailable(scenario.input, new Date(instant));
        expect(answer !== null, `scenario ${seed} at ${new Date(instant).toISOString()}`).toBe(offered.has(instant));
      }
    }
  });

  it("nextOpenSlot agrees with the head of the list", () => {
    for (let seed = 1; seed <= 120; seed++) {
      const scenario = randomScenario(seed + 30_000, 0, 1440);
      expect(nextOpenSlot(scenario.input), `scenario ${seed}`).toEqual(generateSlots(scenario.input)[0] ?? null);
    }
  });
});
