import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/server/db/client";
import { getBusiness } from "@/server/businesses/service";
import { resetRateLimits } from "@/server/security/rate-limit";
import { generateSlots } from "@/server/booking/slots";
import { previewSlots, updateOperations } from "@/server/settings/operations";
import { PATCH as operationsRoute } from "@/app/api/app/settings/operations/route";
import { POST as previewSlotsRoute } from "@/app/api/app/settings/operations/preview-slots/route";
import { defaultSettings } from "@/lib/defaults";
import type { SlotPreview } from "@/lib/dto/operations";
import type { BookingSettings, BusinessSettings, EstimateSettings, FollowUpSettings } from "@/lib/types";
import { addBooking, call, createTenant, type Tenant } from "./helpers";

let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  acme = await createTenant("Ops Co");
  rival = await createTenant("Other Ops Co");
});

beforeEach(() => resetRateLimits());

afterAll(async () => {
  await closeDb();
});

const estimate = (o: Partial<EstimateSettings> = {}): EstimateSettings => ({ ...defaultSettings().estimate, ...o });
const followUps = (o: Partial<FollowUpSettings> = {}): FollowUpSettings => ({ ...defaultSettings().followUps, ...o });
const booking = (o: Partial<BookingSettings> = {}): BookingSettings => ({ ...defaultSettings().booking, ...o });

function save(t: Tenant, section: string, data: unknown) {
  return call<{ section: string; data: unknown }>(operationsRoute, { method: "PATCH", path: "/api/app/settings/operations", cookie: t.cookie, body: { section, data } });
}

async function settingsOf(t: Tenant): Promise<BusinessSettings> {
  return (await getBusiness(t.business.id))!.settings;
}

describe("PATCH /api/app/settings/operations: estimate", () => {
  it("saves the section", async () => {
    const data = estimate({ mode: "review", validDays: 45, autoSendMaxCents: null, priceBookOnly: true, showTiers: false, disclaimer: "  Permit fees are extra.  " });
    const res = await save(acme, "estimate", data);
    expect(res.status).toBe(200);
    expect(res.data.data).toEqual({ ...data, disclaimer: "Permit fees are extra." });
    expect((await settingsOf(acme)).estimate).toEqual({ ...data, disclaimer: "Permit fees are extra." });
  });

  it.each([
    ["an unknown mode", { mode: "sometimes" }, "data.mode"],
    ["validity under a week", { validDays: 3 }, "data.validDays"],
    ["validity over 120 days", { validDays: 365 }, "data.validDays"],
    ["a negative auto-send cap", { autoSendMaxCents: -100 }, "data.autoSendMaxCents"],
    ["fractional cents", { autoSendMaxCents: 100_000.5 }, "data.autoSendMaxCents"],
    ["a note that is too long", { disclaimer: "x".repeat(601) }, "data.disclaimer"],
  ])("refuses %s", async (_name, change, field) => {
    const res = await save(acme, "estimate", { ...estimate(), ...change });
    expect(res.status).toBe(400);
    expect(Object.keys(res.error?.fields ?? {})).toContain(field);
  });

  it("refuses unknown fields and unknown sections", async () => {
    expect((await save(acme, "estimate", { ...estimate(), extra: true })).status).toBe(400);
    expect((await save(acme, "form", { headline: "x" })).status).toBe(400);
  });
});

describe("PATCH /api/app/settings/operations: followUps", () => {
  it("saves the section with reminders earliest first", async () => {
    const res = await save(acme, "followUps", followUps({ stepsHours: [6, 48], reminderHours: [3, 24], quietStart: 7, quietEnd: 19 }));
    expect(res.status).toBe(200);
    expect((await settingsOf(acme)).followUps).toEqual(followUps({ stepsHours: [6, 48], reminderHours: [24, 3], quietStart: 7, quietEnd: 19 }));
  });

  it.each([
    ["more than four steps", { stepsHours: [1, 3, 24, 72, 168] }, "data.stepsHours"],
    ["steps out of order", { stepsHours: [24, 3] }, "data.stepsHours"],
    ["the same step twice", { stepsHours: [24, 24] }, "data.stepsHours"],
    ["a step of zero hours", { stepsHours: [0] }, "data.stepsHours.0"],
    ["follow-ups on with no steps", { enabled: true, stepsHours: [] }, "data.stepsHours"],
    ["a sending window under four hours", { quietStart: 9, quietEnd: 12 }, "data.quietEnd"],
    ["a sending window that ends before it starts", { quietStart: 20, quietEnd: 8 }, "data.quietEnd"],
    ["an hour past midnight", { quietStart: 24 }, "data.quietStart"],
    ["more than three reminders", { reminderHours: [48, 24, 6, 3] }, "data.reminderHours"],
    ["the same reminder twice", { reminderHours: [24, 24] }, "data.reminderHours"],
  ])("refuses %s", async (_name, change, field) => {
    const res = await save(acme, "followUps", { ...followUps(), ...change });
    expect(res.status).toBe(400);
    expect(Object.keys(res.error?.fields ?? {})).toContain(field);
  });

  it("allows follow-ups off with no steps", async () => {
    expect((await save(acme, "followUps", followUps({ enabled: false, stepsHours: [] }))).status).toBe(200);
  });
});

describe("PATCH /api/app/settings/operations: booking", () => {
  it("saves the section with ranges and time off in order", async () => {
    const data = booking({
      hours: { ...booking().hours, tue: [{ start: "13:00", end: "17:00" }, { start: "08:00", end: "12:00" }] },
      timeOff: [{ from: "2027-03-10", to: "2027-03-12", label: "Trade show" }, { from: "2027-01-02", to: "2027-01-02" }],
    });
    const res = await save(acme, "booking", data);
    expect(res.status).toBe(200);
    const saved = (await settingsOf(acme)).booking;
    expect(saved.hours.tue).toEqual([{ start: "08:00", end: "12:00" }, { start: "13:00", end: "17:00" }]);
    expect(saved.timeOff).toEqual([{ from: "2027-01-02", to: "2027-01-02" }, { from: "2027-03-10", to: "2027-03-12", label: "Trade show" }]);
  });

  const day = (ranges: { start: string; end: string }[]) => ({ ...booking().hours, wed: ranges });

  it.each([
    ["a range that ends before it starts", { hours: day([{ start: "12:00", end: "09:00" }]) }, "data.hours.wed.0.end"],
    ["overlapping ranges", { hours: day([{ start: "08:00", end: "12:00" }, { start: "11:00", end: "15:00" }]) }, "data.hours.wed.1.start"],
    ["a range shorter than the arrival window", { windowMinutes: 120, hours: day([{ start: "08:00", end: "09:00" }]) }, "data.hours.wed.0.end"],
    ["a badly written time", { hours: day([{ start: "8am", end: "12:00" }]) }, "data.hours.wed.0.start"],
    ["a step longer than the window", { windowMinutes: 60, slotStepMinutes: 120 }, "data.slotStepMinutes"],
    ["zero crews", { capacityPerWindow: 0 }, "data.capacityPerWindow"],
    ["a booking horizon of zero days", { maxDaysAhead: 0 }, "data.maxDaysAhead"],
    ["negative notice", { minNoticeHours: -1 }, "data.minNoticeHours"],
    ["time off that ends before it starts", { timeOff: [{ from: "2027-05-10", to: "2027-05-01" }] }, "data.timeOff.0.to"],
    ["a date that does not exist", { timeOff: [{ from: "2027-02-30", to: "2027-03-01" }] }, "data.timeOff.0.from"],
    ["a missing weekday", { hours: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [] } }, "data.hours.sun"],
  ])("refuses %s", async (_name, change, field) => {
    const res = await save(acme, "booking", { ...booking(), ...change });
    expect(res.status).toBe(400);
    expect(Object.keys(res.error?.fields ?? {})).toContain(field);
  });
});

describe("sections saved at the same time", () => {
  it("never overwrite each other or the rest of the settings", async () => {
    const t = await createTenant("Race Co");
    const formBefore = (await settingsOf(t)).form;
    await Promise.all([
      save(t, "estimate", estimate({ validDays: 60 })),
      save(t, "followUps", followUps({ stepsHours: [12] })),
      save(t, "booking", booking({ maxPerDay: 7 })),
      updateOperations(t.business.id, { section: "estimate", data: estimate({ validDays: 60 }) }),
    ]);
    const settings = await settingsOf(t);
    expect(settings.estimate.validDays).toBe(60);
    expect(settings.followUps.stepsHours).toEqual([12]);
    expect(settings.booking.maxPerDay).toBe(7);
    expect(settings.form).toEqual(formBefore);
  });
});

describe("POST /api/app/settings/operations/preview-slots", () => {
  it("lists the windows generateSlots offers for the posted settings and the real bookings", async () => {
    const t = await createTenant("Slots Co");
    const now = new Date();
    const settings = booking({ minNoticeHours: 0, maxDaysAhead: 10, capacityPerWindow: 1, maxPerDay: 6 });
    const before = generateSlots({ settings, timezone: t.business.timezone, now, busy: [] });
    // Fill the third open window, which the preview must then leave out.
    const taken = before[2];
    await addBooking(t.business, taken.start, taken.end);

    const res = await call<{ preview: SlotPreview }>(previewSlotsRoute, { method: "POST", path: "/api/app/settings/operations/preview-slots", cookie: t.cookie, body: settings });
    expect(res.status).toBe(200);
    const expected = generateSlots({ settings, timezone: t.business.timezone, now: new Date(), busy: [{ startsAt: taken.start, endsAt: taken.end }] });
    const preview = res.data.preview;
    expect(preview.total).toBe(expected.length);
    expect(preview.total).toBe(before.length - 1);
    expect(preview.soonest).toBe(expected[0].label);
    expect(preview.existingBookings).toBe(1);
    expect(preview.openDays).toBe(new Set(expected.map((s) => s.day)).size);
    const listed = preview.days.flatMap((d) => d.times.map((x) => x.start));
    expect(listed).not.toContain(taken.start.toISOString());
    expect(listed[0]).toBe(expected[0].start.toISOString());
    expect(preview.days.length).toBeLessThanOrEqual(5);
  });

  it("shows nothing for a week with no hours while booking is off, without saving anything", async () => {
    const t = await createTenant("Closed Co");
    const closed = booking({ enabled: false, hours: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } });
    const res = await call<{ preview: SlotPreview }>(previewSlotsRoute, { method: "POST", path: "/api/app/settings/operations/preview-slots", cookie: t.cookie, body: closed });
    expect(res.data.preview).toMatchObject({ total: 0, soonest: null, days: [] });
    expect((await settingsOf(t)).booking).toEqual(defaultSettings().booking);
  });

  it("says why when booking is on but every day is closed", async () => {
    const t = await createTenant("Closed On Co");
    const closed = booking({ enabled: true, hours: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } });
    const res = await call<{ preview: SlotPreview }>(previewSlotsRoute, { method: "POST", path: "/api/app/settings/operations/preview-slots", cookie: t.cookie, body: closed });
    expect(res.status).toBe(400);
    expect(res.error?.fields?.hours).toBe("Open at least one day, or switch online booking off.");
  });

  it("checks the settings with the same rules as saving", async () => {
    const res = await call(previewSlotsRoute, { method: "POST", path: "/api/app/settings/operations/preview-slots", cookie: acme.cookie, body: booking({ windowMinutes: 60, slotStepMinutes: 120 }) });
    expect(res.status).toBe(400);
    expect(res.error?.fields).toHaveProperty("slotStepMinutes");
  });
});

describe("tenant isolation", () => {
  it("changes only the signed-in business's settings", async () => {
    const before = await settingsOf(rival);
    const res = await save(acme, "booking", booking({ maxPerDay: 2 }));
    expect(res.status).toBe(200);
    expect(await settingsOf(rival)).toEqual(before);
  });

  it("previews against the signed-in business's own bookings only", async () => {
    const settings = booking({ minNoticeHours: 0, maxDaysAhead: 10, capacityPerWindow: 1 });
    const theirs = generateSlots({ settings, timezone: rival.business.timezone, now: new Date(), busy: [] })[0];
    await addBooking(rival.business, theirs.start, theirs.end);
    const mine = await previewSlots(acme.business, settings);
    expect(mine.existingBookings).toBe(0);
    expect(mine.days[0].times[0].start).toBe(theirs.start.toISOString());
  });

  it("asks for sign-in without a session", async () => {
    expect((await call(operationsRoute, { method: "PATCH", path: "/api/app/settings/operations", body: { section: "estimate", data: estimate() } })).status).toBe(401);
    expect((await call(previewSlotsRoute, { method: "POST", path: "/api/app/settings/operations/preview-slots", body: booking() })).status).toBe(401);
  });

  it("refuses a request from another site", async () => {
    const res = await call(operationsRoute, { method: "PATCH", path: "/api/app/settings/operations", cookie: acme.cookie, body: { section: "estimate", data: estimate() } });
    expect(res.status).toBe(200);
    const { NextRequest } = await import("next/server");
    const req = new NextRequest("http://localhost:5000/api/app/settings/operations", {
      method: "PATCH",
      headers: { origin: "https://evil.example", cookie: acme.cookie, "content-type": "application/json" },
      body: JSON.stringify({ section: "estimate", data: estimate() }),
    });
    expect((await operationsRoute(req, { params: Promise.resolve({}) })).status).toBe(403);
  });
});
