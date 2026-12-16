/**
 * Regressions for defects found in review: repeated actions, reminders around
 * marks, the emails of a hand-booked time, the calendar feed under shared
 * calendar servers and across a reschedule, and weeks with a clock change.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { NextRequest } from "next/server";
import type { BookingActionResult, CreateBookingRequest, CreateBookingResult } from "@/lib/dto/bookings";
import { closeDb } from "@/server/db/client";
import { bookableLeads, groupAgenda, jobsAgenda, weekView } from "@/server/booking/dashboard";
import { GET as feed } from "@/app/api/calendar/[token]/route";
import { POST as createBooking } from "@/app/api/app/bookings/route";
import { PATCH as patchBooking } from "@/app/api/app/bookings/[id]/route";
import { bookableLead, bookingRow, call, createTenant, emailsFor, queuedReminders, seedBooking, seedLead, type Tenant } from "./helpers";

afterAll(closeDb);

/**
 * A fixed-offset zone where it is now between 1 am and 3 pm, so a time four
 * hours ahead is still today there whenever the suite runs.
 */
function morningZone(): string {
  const utcHour = new Date().getUTCHours();
  for (let offset = -11; offset <= 12; offset++) {
    const local = (((utcHour + offset) % 24) + 24) % 24;
    // Etc/GMT names have the sign reversed: Etc/GMT-5 is five hours ahead of UTC.
    if (local >= 1 && local <= 15) return offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
  }
  throw new Error("no zone found");
}

function patch(tenant: Tenant, id: string, body: unknown) {
  return call<BookingActionResult>(patchBooking, { method: "PATCH", path: `/api/app/bookings/${id}`, params: { id }, cookie: tenant.cookie, body });
}

function post(tenant: Tenant, body: CreateBookingRequest) {
  return call<CreateBookingResult, Record<string, string>>(createBooking, { method: "POST", path: "/api/app/bookings", params: {}, cookie: tenant.cookie, body });
}

/** A typed-in time `hours` from now in the tenant's zone, on a quarter hour. */
function typedTime(zone: string, hours: number): { date: string; time: string } {
  const local = DateTime.now().setZone(zone).plus({ hours }).startOf("hour");
  return { date: local.toISODate() ?? "", time: local.toFormat("HH:mm") };
}

async function bookTyped(tenant: Tenant, zone: string, hours: number, minutes = 60) {
  const lead = await bookableLead(tenant.business);
  const res = await post(tenant, { leadId: lead.id, time: { type: "custom", ...typedTime(zone, hours), minutes }, address: "48 Elm Street, Austin, TX 78701", allowOverlap: true });
  if (res.data.status !== "booked") throw new Error(`expected a booking, got ${res.status}`);
  return { lead, appointment: res.data.appointment };
}

describe("repeated actions", () => {
  let tenant: Tenant;
  beforeAll(async () => {
    tenant = await createTenant("Repeat Remodeling");
  });

  it("cancels once when two people cancel at the same moment", async () => {
    const lead = await bookableLead(tenant.business, { status: "booked" });
    const booking = await seedBooking(tenant.business, lead, { start: new Date(Date.now() + 3 * 86_400_000) });
    const [a, b] = await Promise.all([patch(tenant, booking.id, { action: "cancel", reason: "first" }), patch(tenant, booking.id, { action: "cancel", reason: "second" })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.data.changed, b.data.changed].sort()).toEqual([false, true]);
    expect(await emailsFor(lead.id, "booking_canceled")).toHaveLength(1);
    expect((await bookingRow(booking.id)).status).toBe("canceled");
  });

  it("treats a second Mark done as done, and still refuses a different mark", async () => {
    const lead = await bookableLead(tenant.business, { status: "booked" });
    const booking = await seedBooking(tenant.business, lead, { start: new Date(Date.now() - 2 * 86_400_000) });
    expect((await patch(tenant, booking.id, { action: "complete" })).data.changed).toBe(true);
    const again = await patch(tenant, booking.id, { action: "complete" });
    expect(again.status).toBe(200);
    expect(again.data).toMatchObject({ changed: false, appointment: { status: "completed" } });
    expect((await patch(tenant, booking.id, { action: "no_show" })).status).toBe(409);
  });

  it("refuses to cancel an appointment whose day has passed, which would email the customer about a past date", async () => {
    const lead = await bookableLead(tenant.business, { status: "booked" });
    const booking = await seedBooking(tenant.business, lead, { start: new Date(Date.now() - 3 * 86_400_000) });
    const res = await patch(tenant, booking.id, { action: "cancel" });
    expect(res.status).toBe(409);
    expect(res.error?.message).toContain("no-show");
    expect(await emailsFor(lead.id)).toHaveLength(0);
    const marked = await patch(tenant, booking.id, { action: "no_show" });
    expect(marked.data.appointment).toMatchObject({ status: "no_show", started: true, passed: true });
  });

  it("does not bring back a canceled appointment through undo", async () => {
    const lead = await bookableLead(tenant.business);
    const booking = await seedBooking(tenant.business, lead, { start: new Date(Date.now() - 86_400_000), status: "canceled" });
    const res = await patch(tenant, booking.id, { action: "undo" });
    expect(res.status).toBe(409);
    expect(res.error?.message).toContain("Book a new time");
  });
});

describe("reminders around a mark made on the day", () => {
  it("drops the reminder still ahead when the visit is marked, and queues it again on undo", async () => {
    const zone = morningZone();
    const tenant = await createTenant("Same Day Remodeling", { timezone: zone, booking: { enabled: false } });
    const { appointment } = await bookTyped(tenant, zone, 5);
    // Only the 3-hour reminder is still ahead of a visit five hours out.
    expect((await queuedReminders(appointment.id)).map((j) => j.payload.hoursBefore)).toEqual([3]);

    expect((await patch(tenant, appointment.id, { action: "complete" })).status).toBe(200);
    expect(await queuedReminders(appointment.id)).toHaveLength(0);

    expect((await patch(tenant, appointment.id, { action: "undo" })).status).toBe(200);
    expect((await queuedReminders(appointment.id)).map((j) => j.payload.hoursBefore)).toEqual([3]);

    expect((await patch(tenant, appointment.id, { action: "no_show" })).status).toBe(200);
    expect(await queuedReminders(appointment.id)).toHaveLength(0);
  });
});

describe("emails for a time the contractor typed in", () => {
  it("tells the customer the real time and length, and keeps the customer's manage link out of the contractor's calendar file", async () => {
    const tenant = await createTenant("Typed Remodeling", { timezone: "America/Chicago", booking: { enabled: false, visitMinutes: 30 } });
    const { lead, appointment } = await bookTyped(tenant, "America/Chicago", 48, 180);
    const manageToken = (await bookingRow(appointment.id)).manageToken;

    const [customer] = await emailsFor(lead.id, "booking_confirmed");
    expect(customer.subject).toContain(`${appointment.dayLabel} · ${appointment.timeLabel}`);
    expect(customer.subject).not.toContain("arrives");
    // The business's usual 30-minute visit length is not this appointment's length.
    expect(customer.text).not.toContain("About 30 minutes");
    const customerIcs = Buffer.from(customer.attachments[0].contentBase64, "base64").toString("utf8").replace(/\r\n /g, "");
    expect(customerIcs).toContain(`/b/${manageToken}`);

    const [contractor] = await emailsFor(lead.id, "contractor_booking");
    expect(contractor.subject).not.toContain("arrives");
    const contractorIcs = Buffer.from(contractor.attachments[0].contentBase64, "base64").toString("utf8").replace(/\r\n /g, "");
    expect(contractorIcs).not.toContain(manageToken);
    expect(contractorIcs).toContain(`/app/leads/${lead.id}`);
    expect(contractorIcs).toContain(`SUMMARY:`);
    expect(contractorIcs).toContain(lead.name);
  });

  it("lets two requests from the same person on the same day be told apart in the picker", async () => {
    const tenant = await createTenant("Picker Remodeling", { timezone: "America/Denver" });
    await seedLead(tenant.business, { status: "viewed", name: "Pat Twice" }, { status: "sent" }, 120);
    await seedLead(tenant.business, { status: "viewed", name: "Pat Twice" }, { status: "sent" }, 30);
    const labels = (await bookableLeads(tenant.business)).filter((l) => l.name === "Pat Twice").map((l) => l.receivedLabel);
    expect(labels).toHaveLength(2);
    expect(labels[0]).toMatch(/^Received \w{3}, \w{3} \d{1,2} at \d{1,2}(:\d{2})? (am|pm)$/);
    expect(new Set(labels).size).toBe(2);
  });
});

describe("calendar feed", () => {
  const fetchFeed = async (token: string, ip: string) => {
    const res = await feed(new NextRequest(`http://localhost:5000/api/calendar/${token}.ics`, { headers: { "x-forwarded-for": ip } }), { params: Promise.resolve({ token: `${token}.ics` }) });
    return { status: res.status, body: res.status === 200 ? (await res.text()).replace(/\r\n /g, "") : "" };
  };

  it("does not shut out other contractors fetched from the same calendar server", async () => {
    const one = await createTenant("Feed One");
    const two = await createTenant("Feed Two");
    const sharedIp = "66.249.66.1";
    // One address polled far too often is limited on its own…
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await fetchFeed(one.business.calendarToken, sharedIp)).status);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
    // …while other contractors' calendars, fetched by the same server well past 60 times a minute, still load.
    const three = await createTenant("Feed Three");
    const others: number[] = [];
    for (let i = 0; i < 25; i++) for (const tenant of [two, three]) others.push((await fetchFeed(tenant.business.calendarToken, sharedIp)).status);
    expect(others.every((s) => s === 200)).toBe(true);
  });

  it("keeps the UID, raises SEQUENCE on a move, drops canceled ones and carries no customer email or manage link", async () => {
    const tenant = await createTenant("Feed Moves");
    const lead = await bookableLead(tenant.business, { status: "booked", name: "Morgan Feed" });
    const start = new Date(Date.now() + 3 * 86_400_000);
    start.setUTCMinutes(0, 0, 0);
    const booking = await seedBooking(tenant.business, lead, { start: new Date(start.getTime() - 4 * 3_600_000) });
    const before = await fetchFeed(tenant.business.calendarToken, "198.51.100.7");
    expect(before.body).toContain(`UID:${booking.id}@tradequotes`);
    expect(before.body).toContain("SEQUENCE:0");

    // The app's own reschedule needs an open window; wait a second so the revision counter can move.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const target = (await call<{ days: { slots: { start: string }[] }[] }, Record<string, string>>((await import("@/app/api/app/bookings/slots/route")).GET, { method: "GET", path: `/api/app/bookings/slots?exclude=${booking.id}`, params: {}, cookie: tenant.cookie })).data.days
      .flatMap((d) => d.slots)
      .find((s) => new Date(s.start).getTime() > Date.now() + 86_400_000);
    if (!target) throw new Error("no open window");
    expect((await patch(tenant, booking.id, { action: "reschedule", start: target.start })).status).toBe(200);

    const after = await fetchFeed(tenant.business.calendarToken, "198.51.100.7");
    expect(after.body).toContain(`UID:${booking.id}@tradequotes`);
    const sequence = Number(after.body.match(/SEQUENCE:(\d+)/)?.[1]);
    expect(sequence).toBeGreaterThan(0);
    expect(after.body).toContain(`DTSTART:${target.start.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")}`);
    expect(after.body).not.toContain(lead.email);
    expect(after.body).not.toContain((await bookingRow(booking.id)).manageToken);
    expect(after.body).not.toContain("/b/");

    expect((await patch(tenant, booking.id, { action: "cancel" })).status).toBe(200);
    expect((await fetchFeed(tenant.business.calendarToken, "198.51.100.7")).body).not.toContain(booking.id);
  });
});

describe("weeks with a clock change", () => {
  it("shows seven business-local days and today's appointments on the spring-forward Sunday", async () => {
    const tenant = await createTenant("Spring Remodeling", { timezone: "America/New_York" });
    // Sunday Mar 14, 2027: clocks in New York jump from 2 am to 3 am.
    const sunday = async (name: string, iso: string) => {
      const { lead } = await seedLead(tenant.business, { status: "booked", name });
      return seedBooking(tenant.business, lead, { start: new Date(iso) });
    };
    await sunday("Before the change", "2027-03-14T06:30:00Z"); // 1:30 am EST
    await sunday("After the change", "2027-03-14T07:30:00Z"); // 3:30 am EDT
    await sunday("Monday morning", "2027-03-15T13:00:00Z"); // 9 am EDT
    const now = new Date("2027-03-14T16:00:00Z"); // noon EDT on the Sunday

    const week = await weekView(tenant.business, undefined, now);
    expect(week.days.map((d) => d.day)).toEqual(["2027-03-08", "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12", "2027-03-13", "2027-03-14"]);
    expect(week.label).toBe("Mar 8 – 14, 2027");
    const sundayColumn = week.days[6];
    expect(sundayColumn).toMatchObject({ weekday: "Sun", isToday: true });
    expect(sundayColumn.items.map((i) => [i.customerName, i.timeLabel])).toEqual([
      ["Before the change", "1:30–4:30 am"],
      ["After the change", "3:30–5:30 am"],
    ]);
    expect(week.next).toBe("2027-03-15");

    const { groups, overview } = await jobsAgenda(tenant.business, now);
    expect(groups.map((g) => [g.key, g.items.map((i) => i.customerName)])).toEqual([
      ["today", ["Before the change", "After the change"]],
      ["tomorrow", ["Monday morning"]],
    ]);
    expect(overview.todayCount).toBe(2);
    expect(overview.weekCount).toBe(2);
    // The same split from groupAgenda alone, for a viewer far from New York.
    expect(groupAgenda(groups.flatMap((g) => g.items), "America/New_York", now).map((g) => g.key)).toEqual(["today", "tomorrow"]);
  });
});
