import { and, eq, sql } from "drizzle-orm";
import { newId, newToken } from "@/lib/ids";
import type { BookingKind, BookingSettings, BookingStatus } from "@/lib/types";
import { getDb, schema } from "@/server/db/client";
import type { Booking, Business, Lead } from "@/server/db/schema";
import { createTenant as createAddressedTenant, seedLead, type Tenant } from "../leads-dashboard/helpers";

export { call, seedLead, type Tenant } from "../leads-dashboard/helpers";

/** Open every day around the clock, two-hour windows, one crew: any whole even hour from now on can be booked. */
export const OPEN_ALL_DAY: Partial<BookingSettings> = {
  enabled: true,
  windowMinutes: 120,
  slotStepMinutes: 120,
  capacityPerWindow: 1,
  minNoticeHours: 0,
  maxDaysAhead: 14,
  maxPerDay: 12,
  requirePhone: false,
  timeOff: [],
  hours: Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [{ start: "00:00", end: "24:00" }]])) as BookingSettings["hours"],
};

/** A signed-in contractor with a postal address and the given booking settings and time zone. */
export async function createTenant(name: string, opts: { timezone?: string; booking?: Partial<BookingSettings> } = {}): Promise<Tenant> {
  const tenant = await createAddressedTenant(name);
  return { ...tenant, business: await updateBusiness(tenant.business, { timezone: opts.timezone, booking: opts.booking ?? OPEN_ALL_DAY }) };
}

export async function updateBusiness(business: Business, change: { timezone?: string; booking?: Partial<BookingSettings> }): Promise<Business> {
  const db = await getDb();
  const settings = { ...business.settings, booking: { ...business.settings.booking, ...change.booking } };
  const [row] = await db
    .update(schema.businesses)
    .set({ settings, ...(change.timezone ? { timezone: change.timezone } : {}) })
    .where(eq(schema.businesses.id, business.id))
    .returning();
  return row;
}

/** An appointment inserted directly, for states the API only reaches over time (a visit in the past). */
export async function seedBooking(
  business: Business,
  lead: Lead,
  opts: { start: Date; minutes?: number; status?: BookingStatus; kind?: BookingKind; address?: string; note?: string },
): Promise<Booking> {
  const db = await getDb();
  const [row] = await db
    .insert(schema.bookings)
    .values({
      id: newId("bkg"),
      businessId: business.id,
      leadId: lead.id,
      kind: opts.kind ?? "visit",
      status: opts.status ?? "confirmed",
      startsAt: opts.start,
      endsAt: new Date(opts.start.getTime() + (opts.minutes ?? 120) * 60_000),
      timezone: business.timezone,
      address: opts.address ?? "48 Elm Street, Austin, TX 78701",
      customerNote: opts.note ?? "",
      manageToken: newToken(24),
    })
    .returning();
  return row;
}

/** A request with an estimate that was sent, ready to be booked. */
export async function bookableLead(business: Business, lead: Parameters<typeof seedLead>[1] = {}): Promise<Lead> {
  return (await seedLead(business, { status: "viewed", phone: "5125550142", addressLine: "48 Elm Street, Austin, TX 78701", ...lead }, { status: "sent" })).lead;
}

export async function emailsFor(leadId: string, kind?: string) {
  const db = await getDb();
  return db
    .select()
    .from(schema.emails)
    .where(kind ? and(eq(schema.emails.leadId, leadId), eq(schema.emails.kind, kind)) : eq(schema.emails.leadId, leadId));
}

export async function queuedReminders(bookingId: string) {
  const db = await getDb();
  return db
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.type, "booking.reminder"), eq(schema.jobs.status, "queued"), sql`${schema.jobs.payload}->>'bookingId' = ${bookingId}`));
}

export async function bookingRow(id: string): Promise<Booking> {
  const db = await getDb();
  const [row] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, id));
  return row;
}

export async function leadRow(id: string): Promise<Lead> {
  const db = await getDb();
  const [row] = await db.select().from(schema.leads).where(eq(schema.leads.id, id));
  return row;
}
