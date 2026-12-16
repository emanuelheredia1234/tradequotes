import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import type { CreateBookingRequest, CreateBookingResult } from "@/lib/dto/bookings";
import { closeDb } from "@/server/db/client";
import { POST as createBooking } from "@/app/api/app/bookings/route";
import { bookingRow, bookableLead, call, createTenant, emailsFor, leadRow, queuedReminders, seedBooking, type Tenant } from "./helpers";

afterAll(closeDb);

let acme: Tenant;

beforeAll(async () => {
  // Online booking off: the contractor can still put a visit in at a time of their own.
  acme = await createTenant("Acme Remodeling", { timezone: "America/Los_Angeles", booking: { enabled: false } });
});

function post(body: CreateBookingRequest, cookie = acme.cookie) {
  return call<CreateBookingResult, Record<string, string>>(createBooking, { method: "POST", path: "/api/app/bookings", params: {}, cookie, body });
}

/** A local date `days` from today in Los Angeles. */
function localDate(days: number): string {
  return DateTime.now().setZone("America/Los_Angeles").plus({ days }).toISODate() ?? "";
}

describe("booking a time the contractor types in", () => {
  it("books it in the business time zone with the same side effects as an open window", async () => {
    const lead = await bookableLead(acme.business);
    const date = localDate(5);
    const res = await post({ leadId: lead.id, time: { type: "custom", date, time: "07:30", minutes: 90 }, address: "9 Bay Road, Oakland, CA", note: "Bring the tile samples" });
    expect(res.status).toBe(200);
    if (res.data.status !== "booked") throw new Error("expected a booking");
    const appointment = res.data.appointment;
    const expectedStart = DateTime.fromISO(`${date}T07:30`, { zone: "America/Los_Angeles" });
    expect(appointment).toMatchObject({ day: date, timeLabel: "7:30–9 am", status: "confirmed", address: "9 Bay Road, Oakland, CA" });
    expect(new Date(appointment.start).getTime()).toBe(expectedStart.toMillis());
    expect(new Date(appointment.end).getTime()).toBe(expectedStart.plus({ minutes: 90 }).toMillis());

    expect(await emailsFor(lead.id, "booking_confirmed")).toHaveLength(1);
    const alert = await emailsFor(lead.id, "contractor_booking");
    expect(alert).toHaveLength(1);
    expect(alert[0].attachments[0].contentType).toContain("text/calendar");
    expect(await queuedReminders(appointment.id)).toHaveLength(2);
    expect(await leadRow(lead.id)).toMatchObject({ status: "booked", addressLine: "9 Bay Road, Oakland, CA", followUpStopReason: "booked" });
    expect((await bookingRow(appointment.id)).timezone).toBe("America/Los_Angeles");
  });

  it("warns about an overlap and books only once the contractor confirms", async () => {
    const other = await bookableLead(acme.business, { name: "Dana Whitfield" });
    const date = localDate(6);
    const busyStart = DateTime.fromISO(`${date}T09:00`, { zone: "America/Los_Angeles" }).toJSDate();
    await seedBooking(acme.business, other, { start: busyStart, minutes: 120 });

    const lead = await bookableLead(acme.business);
    const body: CreateBookingRequest = { leadId: lead.id, time: { type: "custom", date, time: "10:00", minutes: 60 }, address: "9 Bay Road, Oakland, CA" };
    const first = await post(body);
    expect(first.status).toBe(200);
    expect(first.data).toEqual({ status: "overlap", overlaps: [{ customerName: "Dana Whitfield", whenLabel: expect.stringMatching(/ · 9–11 am$/) }] });
    expect(await emailsFor(lead.id)).toHaveLength(0);
    expect((await leadRow(lead.id)).status).toBe("viewed");

    // Back to back is not an overlap.
    const adjacent = await post({ ...body, time: { type: "custom", date, time: "11:00", minutes: 60 } });
    expect(adjacent.data.status).toBe("booked");

    const lead2 = await bookableLead(acme.business);
    const confirmed = await post({ ...body, leadId: lead2.id, allowOverlap: true });
    expect(confirmed.data.status).toBe("booked");
  });

  it("refuses a time that has passed, a time the clocks skip and an unreadable time", async () => {
    const lead = await bookableLead(acme.business);
    const past = await post({ leadId: lead.id, time: { type: "custom", date: localDate(-1), time: "10:00", minutes: 60 }, address: "9 Bay Road, Oakland" });
    expect(past.status).toBe(400);
    expect(past.error?.fields?.["time.time"]).toContain("passed");

    const springForward = DateTime.fromObject({ year: DateTime.now().year + 1, month: 3, day: 1 }, { zone: "America/Los_Angeles" });
    // The second Sunday of March: 2:00 to 2:59 am never happens there.
    const firstSunday = springForward.plus({ days: (7 - springForward.weekday) % 7 });
    const gapDay = firstSunday.plus({ weeks: 1 }).toISODate() ?? "";
    const gap = await post({ leadId: lead.id, time: { type: "custom", date: gapDay, time: "02:30", minutes: 60 }, address: "9 Bay Road, Oakland", allowOverlap: true });
    expect(gap.status).toBe(400);
    expect(gap.error?.fields?.["time.time"]).toContain("clocks change");

    const bad = await post({ leadId: lead.id, time: { type: "custom", date: localDate(2), time: "25:00", minutes: 60 }, address: "9 Bay Road, Oakland" });
    expect(bad.status).toBe(400);
    expect(bad.error?.fields?.["time.time"]).toBeTruthy();

    const tooLong = await post({ leadId: lead.id, time: { type: "custom", date: localDate(2), time: "09:00", minutes: 2000 }, address: "9 Bay Road, Oakland" });
    expect(tooLong.status).toBe(400);
    expect(await emailsFor(lead.id)).toHaveLength(0);
  });

  it("refuses a request that is closed or already has an appointment", async () => {
    const won = await bookableLead(acme.business, { status: "won" });
    const closed = await post({ leadId: won.id, time: { type: "custom", date: localDate(3), time: "09:00", minutes: 60 }, address: "9 Bay Road, Oakland" });
    expect(closed.status).toBe(409);

    const lead = await bookableLead(acme.business);
    await seedBooking(acme.business, lead, { start: new Date(Date.now() + 8 * 86_400_000) });
    const twice = await post({ leadId: lead.id, time: { type: "custom", date: localDate(3), time: "09:00", minutes: 60 }, address: "9 Bay Road, Oakland", allowOverlap: true });
    expect(twice.status).toBe(409);
  });

  it("says plainly that open windows need online booking switched on", async () => {
    const lead = await bookableLead(acme.business);
    const res = await post({ leadId: lead.id, time: { type: "slot", start: new Date(Date.now() + 86_400_000).toISOString() }, address: "9 Bay Road, Oakland" });
    expect(res.status).toBe(409);
    expect(res.error?.message).toContain("Online booking is off");
  });
});
