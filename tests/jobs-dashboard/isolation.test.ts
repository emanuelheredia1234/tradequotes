import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Appointment } from "@/lib/dto/bookings";
import { GET as listRoute, POST as createRoute } from "@/app/api/app/bookings/route";
import { GET as slotsRoute } from "@/app/api/app/bookings/slots/route";
import { PATCH as patchRoute } from "@/app/api/app/bookings/[id]/route";
import { POST as calendarLinkRoute } from "@/app/api/app/bookings/calendar-link/route";
import { bookableLead, bookingRow, call, createTenant, emailsFor, leadRow, seedBooking, type Tenant } from "./helpers";

afterAll(closeDb);

let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  acme = await createTenant("Acme Remodeling");
  rival = await createTenant("Rival Remodeling");
});

type Params = Record<string, string>;
type AnyHandler = Parameters<typeof call<unknown, Params>>[0];

function today(offsetDays = 0): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

describe("tenant isolation", () => {
  it("never shows, moves or cancels another business's appointment", async () => {
    const lead = await bookableLead(acme.business, { status: "booked", name: "Private Person" });
    const upcoming = await seedBooking(acme.business, lead, { start: new Date(Date.now() + 2 * 86_400_000), note: "secret gate code" });
    const pastLead = await bookableLead(acme.business, { status: "booked" });
    const past = await seedBooking(acme.business, pastLead, { start: new Date(Date.now() - 86_400_000) });
    const start = new Date(Date.now() + 3 * 86_400_000).toISOString();

    const attempts: { name: string; handler: AnyHandler; method: "GET" | "POST" | "PATCH"; path: string; params: Params; body?: unknown }[] = [
      { name: "slots exclude", handler: slotsRoute as AnyHandler, method: "GET", path: `/api/app/bookings/slots?exclude=${upcoming.id}`, params: {} },
      { name: "book for their lead", handler: createRoute as AnyHandler, method: "POST", path: "/api/app/bookings", params: {}, body: { leadId: lead.id, time: { type: "custom", date: today(4), time: "09:00", minutes: 60 }, address: "1 Hijack Lane", allowOverlap: true } },
      ...[{ action: "complete" }, { action: "no_show" }, { action: "undo" }, { action: "reschedule", start }, { action: "cancel", reason: "hijacked" }].flatMap((body) => [
        { name: `PATCH ${body.action} upcoming`, handler: patchRoute as AnyHandler, method: "PATCH" as const, path: `/api/app/bookings/${upcoming.id}`, params: { id: upcoming.id }, body },
        { name: `PATCH ${body.action} past`, handler: patchRoute as AnyHandler, method: "PATCH" as const, path: `/api/app/bookings/${past.id}`, params: { id: past.id }, body },
      ]),
    ];

    for (const attempt of attempts) {
      const res = await call(attempt.handler, { method: attempt.method, path: attempt.path, params: attempt.params, cookie: rival.cookie, body: attempt.body });
      expect(res.status, attempt.name).toBe(404);
      expect(JSON.stringify(res.data), attempt.name).not.toContain("secret");
    }

    const listed = await call<{ appointments: Appointment[] }, Params>(listRoute as AnyHandler, { method: "GET", path: `/api/app/bookings?from=${today(-3)}&to=${today(10)}`, params: {}, cookie: rival.cookie });
    expect(listed.status).toBe(200);
    expect(listed.data.appointments).toEqual([]);

    expect(await bookingRow(upcoming.id)).toMatchObject({ status: "confirmed", startsAt: upcoming.startsAt, cancelReason: null });
    expect((await bookingRow(past.id)).status).toBe("confirmed");
    expect((await leadRow(lead.id)).status).toBe("booked");
    expect(await emailsFor(lead.id)).toHaveLength(0);
    const db = await getDb();
    expect(await db.select().from(schema.bookings).where(eq(schema.bookings.businessId, rival.business.id))).toHaveLength(0);
  });

  it("lists only the signed-in business's appointments", async () => {
    const mine = await bookableLead(acme.business, { status: "booked", name: "Acme Customer" });
    await seedBooking(acme.business, mine, { start: new Date(Date.now() + 86_400_000) });
    const theirs = await bookableLead(rival.business, { status: "booked", name: "Rival Customer" });
    await seedBooking(rival.business, theirs, { start: new Date(Date.now() + 86_400_000) });
    const res = await call<{ appointments: Appointment[] }, Params>(listRoute as AnyHandler, { method: "GET", path: `/api/app/bookings?from=${today(-1)}&to=${today(3)}`, params: {}, cookie: acme.cookie });
    const names = res.data.appointments.map((a) => a.customerName);
    expect(names).toContain("Acme Customer");
    expect(names).not.toContain("Rival Customer");
  });

  it("resets only the signed-in business's calendar address", async () => {
    const db = await getDb();
    const before = (await db.select().from(schema.businesses).where(eq(schema.businesses.id, acme.business.id)))[0].calendarToken;
    const res = await call(calendarLinkRoute as AnyHandler, { method: "POST", path: "/api/app/bookings/calendar-link", params: {}, cookie: rival.cookie });
    expect(res.status).toBe(200);
    const after = (await db.select().from(schema.businesses).where(eq(schema.businesses.id, acme.business.id)))[0].calendarToken;
    expect(after).toBe(before);
  });

  it("asks for sign-in on every route without a session", async () => {
    const id = "bkg_aaaaaaaaaaaaaaaaaaaaaa";
    const routes: [AnyHandler, "GET" | "POST" | "PATCH", string, Params, unknown][] = [
      [listRoute as AnyHandler, "GET", `/api/app/bookings?from=${today()}&to=${today(1)}`, {}, undefined],
      [createRoute as AnyHandler, "POST", "/api/app/bookings", {}, {}],
      [slotsRoute as AnyHandler, "GET", "/api/app/bookings/slots", {}, undefined],
      [patchRoute as AnyHandler, "PATCH", `/api/app/bookings/${id}`, { id }, { action: "complete" }],
      [calendarLinkRoute as AnyHandler, "POST", "/api/app/bookings/calendar-link", {}, undefined],
    ];
    for (const [handler, method, path, params, body] of routes) {
      expect((await call(handler, { method, path, params, body })).status, path).toBe(401);
    }
  });

  it("refuses a request from another site", async () => {
    const lead = await bookableLead(acme.business, { status: "booked" });
    const booking = await seedBooking(acme.business, lead, { start: new Date(Date.now() - 3_600_000) });
    const { NextRequest } = await import("next/server");
    const req = new NextRequest(`http://localhost:5000/api/app/bookings/${booking.id}`, {
      method: "PATCH",
      headers: { origin: "https://evil.example", cookie: acme.cookie, "content-type": "application/json" },
      body: JSON.stringify({ action: "complete" }),
    });
    const res = await patchRoute(req, { params: Promise.resolve({ id: booking.id }) });
    expect(res.status).toBe(403);
    expect((await bookingRow(booking.id)).status).toBe("confirmed");
  });
});
