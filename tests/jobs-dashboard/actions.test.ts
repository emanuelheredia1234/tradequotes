import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { SlotsResponse } from "@/lib/api";
import type { BookingActionResult, CreateBookingResult } from "@/lib/dto/bookings";
import { closeDb, getDb, schema } from "@/server/db/client";
import { POST as createBooking } from "@/app/api/app/bookings/route";
import { GET as getSlots } from "@/app/api/app/bookings/slots/route";
import { PATCH as patchBooking } from "@/app/api/app/bookings/[id]/route";
import { bookableLead, bookingRow, call, createTenant, emailsFor, leadRow, queuedReminders, seedBooking, type Tenant } from "./helpers";

afterAll(closeDb);

let acme: Tenant;

beforeAll(async () => {
  acme = await createTenant("Acme Remodeling");
});

async function slots(exclude?: string): Promise<SlotsResponse> {
  const path = `/api/app/bookings/slots${exclude ? `?exclude=${exclude}` : ""}`;
  const res = await call<SlotsResponse, Record<string, string>>(getSlots, { method: "GET", path, params: {}, cookie: acme.cookie });
  expect(res.status).toBe(200);
  return res.data;
}

/** An open window at least a day out, so both default reminders (24 and 3 hours before) are still ahead. */
async function windowAfter(hours: number, exclude?: string): Promise<string> {
  const all = (await slots(exclude)).days.flatMap((d) => d.slots);
  const slot = all.find((s) => new Date(s.start).getTime() > Date.now() + hours * 3_600_000);
  if (!slot) throw new Error("no open window");
  return slot.start;
}

function patch(id: string, body: unknown, cookie = acme.cookie) {
  return call<BookingActionResult>(patchBooking, { method: "PATCH", path: `/api/app/bookings/${id}`, params: { id }, cookie, body });
}

describe("booking an open window for a request", () => {
  it("books it with the customer's confirmation, reminders and the lead moved to booked", async () => {
    const lead = await bookableLead(acme.business);
    const start = await windowAfter(30);
    const res = await call<CreateBookingResult, Record<string, string>>(createBooking, {
      method: "POST",
      path: "/api/app/bookings",
      params: {},
      cookie: acme.cookie,
      body: { leadId: lead.id, time: { type: "slot", start }, address: "48 Elm Street, Austin, TX 78701", phone: "(512) 555-0142", note: "Side gate" },
    });
    expect(res.status).toBe(200);
    if (res.data.status !== "booked") throw new Error("expected a booking");
    const appointment = res.data.appointment;
    expect(appointment).toMatchObject({ status: "confirmed", kind: "visit", customerName: lead.name, note: "Side gate", phone: "(512) 555-0142", range: { lowCents: 50_000, highCents: 90_000 } });
    expect(appointment.start).toBe(start);

    const confirmation = await emailsFor(lead.id, "booking_confirmed");
    expect(confirmation).toHaveLength(1);
    expect(confirmation[0].toEmail).toBe(lead.email);
    expect(confirmation[0].attachments.map((a) => a.filename)).toEqual(["appointment.ics"]);
    expect(await emailsFor(lead.id, "contractor_booking")).toHaveLength(1);
    expect((await queuedReminders(appointment.id)).map((j) => j.payload.hoursBefore).sort()).toEqual([24, 3]);
    expect(await leadRow(lead.id)).toMatchObject({ status: "booked", followUpStopReason: "booked" });

    const db = await getDb();
    const events = await db.select().from(schema.events).where(and(eq(schema.events.leadId, lead.id), eq(schema.events.type, "booking_created")));
    expect(events).toHaveLength(1);
  });

  it("refuses a second appointment for the same request", async () => {
    const lead = await bookableLead(acme.business);
    await seedBooking(acme.business, lead, { start: new Date(Date.now() + 5 * 86_400_000) });
    const res = await call<CreateBookingResult, Record<string, string>>(createBooking, {
      method: "POST",
      path: "/api/app/bookings",
      params: {},
      cookie: acme.cookie,
      body: { leadId: lead.id, time: { type: "slot", start: await windowAfter(30) }, address: "48 Elm Street, Austin" },
    });
    expect(res.status).toBe(409);
    expect(res.error?.message).toContain("already has an appointment");
  });

  it("asks for a phone number when the booking settings require one", async () => {
    const strict = await createTenant("Strict Co", { booking: { requirePhone: true } });
    const lead = await bookableLead(strict.business, { phone: null });
    const start = (await call<SlotsResponse, Record<string, string>>(getSlots, { method: "GET", path: "/api/app/bookings/slots", params: {}, cookie: strict.cookie })).data.days[0].slots[0].start;
    const res = await call<CreateBookingResult, Record<string, string>>(createBooking, { method: "POST", path: "/api/app/bookings", params: {}, cookie: strict.cookie, body: { leadId: lead.id, time: { type: "slot", start }, address: "48 Elm Street, Austin" } });
    expect(res.status).toBe(400);
    expect(res.error?.fields?.phone).toBeTruthy();
  });
});

describe("changing an appointment", () => {
  it("moves it to another open window, emails the customer and re-queues the reminders", async () => {
    const lead = await bookableLead(acme.business);
    const first = await windowAfter(30);
    const booked = await call<CreateBookingResult, Record<string, string>>(createBooking, { method: "POST", path: "/api/app/bookings", params: {}, cookie: acme.cookie, body: { leadId: lead.id, time: { type: "slot", start: first }, address: "48 Elm Street, Austin" } });
    if (booked.data.status !== "booked") throw new Error("expected a booking");
    const id = booked.data.appointment.id;

    // The appointment's own window is offered again when moving it.
    const own = (await slots(id)).days.flatMap((d) => d.slots.map((s) => s.start));
    expect(own).toContain(first);
    expect((await slots()).days.flatMap((d) => d.slots.map((s) => s.start))).not.toContain(first);

    const target = await windowAfter(60, id);
    const res = await patch(id, { action: "reschedule", start: target });
    expect(res.status).toBe(200);
    expect(res.data.appointment).toMatchObject({ start: target, status: "confirmed" });
    expect(await emailsFor(lead.id, "booking_confirmed")).toHaveLength(2);
    const reminders = await queuedReminders(id);
    expect(reminders).toHaveLength(2);
    expect(reminders.every((j) => j.dedupeKey?.endsWith(`:${new Date(target).getTime()}`))).toBe(true);
    expect((await leadRow(lead.id)).status).toBe("booked");
  });

  it("refuses a time that is not open", async () => {
    const lead = await bookableLead(acme.business);
    const booking = await seedBooking(acme.business, lead, { start: new Date(Date.now() + 3 * 86_400_000) });
    const res = await patch(booking.id, { action: "reschedule", start: new Date(Date.now() + 86_400_000 + 17 * 60_000).toISOString() });
    expect(res.status).toBe(409);
    expect((await bookingRow(booking.id)).startsAt.getTime()).toBe(booking.startsAt.getTime());
  });

  it("cancels with the reason kept, tells the customer, drops reminders and reopens the request", async () => {
    const lead = await bookableLead(acme.business);
    const booked = await call<CreateBookingResult, Record<string, string>>(createBooking, { method: "POST", path: "/api/app/bookings", params: {}, cookie: acme.cookie, body: { leadId: lead.id, time: { type: "slot", start: await windowAfter(30) }, address: "48 Elm Street, Austin" } });
    if (booked.data.status !== "booked") throw new Error("expected a booking");
    const id = booked.data.appointment.id;
    expect(await queuedReminders(id)).toHaveLength(2);

    const res = await patch(id, { action: "cancel", reason: "  Truck broke down, sorry.  " });
    expect(res.status).toBe(200);
    expect(res.data.appointment).toMatchObject({ status: "canceled", cancelReason: "Truck broke down, sorry." });
    const canceled = await emailsFor(lead.id, "booking_canceled");
    expect(canceled).toHaveLength(1);
    expect(canceled[0].subject).toContain("Canceled");
    expect(await queuedReminders(id)).toHaveLength(0);
    expect((await leadRow(lead.id)).status).toBe("viewed");

    // Canceling again (a double tap, a second person) succeeds without a second email.
    expect(res.data.changed).toBe(true);
    const again = await patch(id, { action: "cancel" });
    expect(again.status).toBe(200);
    expect(again.data).toMatchObject({ changed: false, appointment: { status: "canceled" } });
    expect(await emailsFor(lead.id, "booking_canceled")).toHaveLength(1);
  });

  it("marks a visit done without touching the estimate, and can undo it", async () => {
    const lead = await bookableLead(acme.business, { status: "booked" });
    const db = await getDb();
    const before = await db.select().from(schema.estimates).where(eq(schema.estimates.leadId, lead.id));
    const booking = await seedBooking(acme.business, lead, { start: new Date(Date.now() - 2 * 3_600_000) });

    const done = await patch(booking.id, { action: "complete" });
    expect(done.status).toBe(200);
    expect(done.data.appointment.status).toBe("completed");
    expect(await db.select().from(schema.estimates).where(eq(schema.estimates.leadId, lead.id))).toEqual(before);
    expect((await leadRow(lead.id)).status).toBe("booked");
    expect(await emailsFor(lead.id)).toHaveLength(0);

    expect((await patch(booking.id, { action: "no_show" })).status).toBe(409);
    const undone = await patch(booking.id, { action: "undo" });
    expect(undone.data.appointment.status).toBe("confirmed");
    expect((await patch(booking.id, { action: "undo" })).data).toMatchObject({ changed: false, appointment: { status: "confirmed" } });
  });

  it("marks a no-show, which reopens the request until it is undone", async () => {
    const lead = await bookableLead(acme.business, { status: "booked" });
    const booking = await seedBooking(acme.business, lead, { start: new Date(Date.now() - 3 * 86_400_000) });
    const res = await patch(booking.id, { action: "no_show" });
    expect(res.data.appointment.status).toBe("no_show");
    expect((await leadRow(lead.id)).status).toBe("viewed");
    await patch(booking.id, { action: "undo" });
    expect((await bookingRow(booking.id)).status).toBe("confirmed");
    expect((await leadRow(lead.id)).status).toBe("booked");
  });

  it("cannot mark a visit before its day, or undo one when the customer has booked again", async () => {
    const lead = await bookableLead(acme.business, { status: "booked" });
    const future = await seedBooking(acme.business, lead, { start: new Date(Date.now() + 3 * 86_400_000) });
    const early = await patch(future.id, { action: "complete" });
    expect(early.status).toBe(409);
    expect((await bookingRow(future.id)).status).toBe("confirmed");

    const other = await bookableLead(acme.business, { status: "booked" });
    const missed = await seedBooking(acme.business, other, { start: new Date(Date.now() - 86_400_000), status: "no_show" });
    await seedBooking(acme.business, other, { start: new Date(Date.now() + 4 * 86_400_000) });
    const undo = await patch(missed.id, { action: "undo" });
    expect(undo.status).toBe(409);
    expect((await bookingRow(missed.id)).status).toBe("no_show");
  });

  it("rejects an unknown action", async () => {
    const lead = await bookableLead(acme.business);
    const booking = await seedBooking(acme.business, lead, { start: new Date(Date.now() + 86_400_000) });
    expect((await patch(booking.id, { action: "delete" })).status).toBe(400);
  });
});
