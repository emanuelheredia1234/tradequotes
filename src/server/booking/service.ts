import "server-only";
import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { firstName, formatWindow, normalizePhone } from "@/lib/format";
import { newId, newToken } from "@/lib/ids";
import type { BookingKind } from "@/lib/types";
import { getDb, schema, type DbOrTx } from "../db/client";
import { appUrl } from "../env";
import { badRequest, conflict, gone, notFound } from "../http/errors";
import { enqueue } from "../jobs/queue";
import { queueEmail } from "../email/send";
import { renderEmail } from "../email/render";
import type { EmailAttachment } from "../email/types";
import { track } from "../analytics/events";
import { getBusiness } from "../businesses/service";
import { logger } from "../log";
import type { Booking, Business, Lead } from "../db/schema";
import { generateSlots, isSlotAvailable, type Busy, type Slot } from "./slots";
import { bookingIcs, googleCalendarUrl } from "./ics";
import { bookingManagePath, contractorRecipients, emailBusinessFor, estimateUrl, leadDashboardUrl, rangeText } from "../leads/compose";
import { latestEstimate } from "../leads/estimate-job";

const log = logger("booking");
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export function appointmentLabel(kind: BookingKind, freeEstimates: boolean): string {
  if (kind === "job") return "Service appointment";
  return freeEstimates ? "Free on-site visit" : "On-site estimate visit";
}

/** "Tue, Jan 5 · arrives 9–11 am" */
export function whenLabel(booking: Pick<Booking, "startsAt" | "endsAt" | "timezone">): string {
  const w = formatWindow(booking.startsAt, booking.endsAt, booking.timezone);
  return `${w.day} · arrives ${w.time}`;
}

async function busyTimes(businessId: string, from: Date, to: Date, excludeId?: string, tx?: DbOrTx): Promise<Busy[]> {
  const db = tx ?? (await getDb());
  const rows = await db
    .select({ id: schema.bookings.id, startsAt: schema.bookings.startsAt, endsAt: schema.bookings.endsAt })
    .from(schema.bookings)
    .where(and(eq(schema.bookings.businessId, businessId), eq(schema.bookings.status, "confirmed"), gte(schema.bookings.endsAt, from), lte(schema.bookings.startsAt, to)));
  return rows.filter((r) => r.id !== excludeId).map((r) => ({ startsAt: r.startsAt, endsAt: r.endsAt }));
}

/** Arrival windows a customer can still book, soonest first. */
export async function openSlots(business: Business, opts: { excludeBookingId?: string; now?: Date } = {}): Promise<Slot[]> {
  const settings = business.settings.booking;
  if (!settings.enabled) return [];
  const now = opts.now ?? new Date();
  const busy = await busyTimes(business.id, new Date(now.getTime() - DAY_MS), new Date(now.getTime() + (settings.maxDaysAhead + 2) * DAY_MS), opts.excludeBookingId);
  return generateSlots({ settings, timezone: business.timezone, now, busy });
}

function calendarText(business: Business, lead: Lead, booking: Booking, label: string) {
  const lines = [`${label} for ${lead.serviceName}`, `Customer: ${lead.name}`, lead.phone ? `Phone: ${lead.phone}` : "", booking.customerNote ? `Note: ${booking.customerNote}` : "", `Manage: ${appUrl()}${bookingManagePath(booking)}`];
  return { summary: `${label}: ${business.name}`, description: lines.filter(Boolean).join("\n") };
}

function icsAttachment(business: Business, lead: Lead, booking: Booking, label: string, opts: { canceled?: boolean; sequence?: number; organizerEmail?: string | null } = {}): EmailAttachment {
  const text = calendarText(business, lead, booking, label);
  const ics = bookingIcs({
    uid: `${booking.id}@tradequotes`,
    start: booking.startsAt,
    end: booking.endsAt,
    summary: text.summary,
    description: text.description,
    location: booking.address,
    organizerName: business.name,
    // Calendar apps may ignore a cancellation without an organizer, so the owner stands in for a missing business address.
    organizerEmail: business.email ?? opts.organizerEmail ?? null,
    url: appUrl() + bookingManagePath(booking),
    sequence: opts.sequence ?? 0,
    canceled: opts.canceled,
  });
  return { filename: opts.canceled ? "canceled.ics" : "appointment.ics", contentType: "text/calendar; charset=utf-8; method=" + (opts.canceled ? "CANCEL" : "PUBLISH"), contentBase64: Buffer.from(ics, "utf8").toString("base64") };
}

async function ownerEmail(business: Business): Promise<string | null> {
  const db = await getDb();
  const [owner] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, business.ownerUserId));
  return owner?.email ?? null;
}

async function sendBookingEmails(business: Business, lead: Lead, booking: Booking, change: "booked" | "rescheduled" | "canceled", canceledBy: "customer" | "business" = "customer"): Promise<void> {
  const label = appointmentLabel(booking.kind, business.profile.freeEstimates);
  const emailBiz = await emailBusinessFor(business);
  const when = whenLabel(booking);
  const text = calendarText(business, lead, booking, label);
  // The update counter lets calendar apps replace the earlier entry instead of adding a second one.
  const sequence = Math.floor((booking.updatedAt.getTime() - booking.createdAt.getTime()) / 1000);
  const stamp = booking.updatedAt.getTime();
  const organizerEmail = business.email ? null : await ownerEmail(business);

  if (change === "canceled") {
    const rendered = renderEmail("booking_canceled", { business: emailBiz, customerFirstName: firstName(lead.name), serviceName: lead.serviceName, estimateUrl: estimateUrl(lead), whenLabel: when, canceledBy });
    await queueEmail({ kind: "booking_canceled", to: lead.email, fromName: business.name, replyTo: business.email, rendered, attachments: [icsAttachment(business, lead, booking, label, { canceled: true, sequence, organizerEmail })], businessId: business.id, leadId: lead.id, dedupeKey: `booking-canceled:${booking.id}` });
  } else {
    const rendered = renderEmail("booking_confirmed", {
      business: emailBiz,
      customerFirstName: firstName(lead.name),
      serviceName: lead.serviceName,
      estimateUrl: estimateUrl(lead),
      appointmentLabel: label,
      whenLabel: when,
      address: booking.address,
      visitMinutes: business.settings.booking.visitMinutes,
      manageUrl: appUrl() + bookingManagePath(booking),
      googleCalendarUrl: googleCalendarUrl({ start: booking.startsAt, end: booking.endsAt, title: text.summary, details: text.description, location: booking.address }),
      rescheduled: change === "rescheduled",
    });
    await queueEmail({ kind: "booking_confirmed", to: lead.email, fromName: business.name, replyTo: business.email, rendered, attachments: [icsAttachment(business, lead, booking, label, { sequence, organizerEmail })], businessId: business.id, leadId: lead.id, dedupeKey: `booking:${booking.id}:${stamp}` });
  }

  if (business.settings.notifications.newBooking) {
    const estimate = await latestEstimate(lead.id);
    const rendered = renderEmail("contractor_booking", {
      business: emailBiz,
      change,
      leadName: lead.name,
      leadPhone: booking.phone ?? lead.phone,
      serviceName: lead.serviceName,
      appointmentLabel: label,
      whenLabel: when,
      address: booking.address,
      customerNote: booking.customerNote,
      rangeText: rangeText(estimate),
      leadUrl: leadDashboardUrl(lead),
    });
    const attachments = [icsAttachment(business, lead, booking, label, { canceled: change === "canceled", sequence, organizerEmail })];
    for (const to of contractorRecipients(business, await ownerEmail(business))) {
      await queueEmail({ kind: "contractor_booking", to, fromName: "TradeQuotes", replyTo: lead.email, rendered, attachments, businessId: business.id, leadId: lead.id, dedupeKey: `contractor-booking:${booking.id}:${change}:${stamp}:${to}` });
    }
  }
}

async function scheduleReminders(business: Business, booking: Booking): Promise<void> {
  const stamp = booking.startsAt.getTime();
  for (const hours of business.settings.followUps.reminderHours.slice(0, 3)) {
    const runAt = new Date(booking.startsAt.getTime() - hours * HOUR_MS);
    // A reminder that would fire within minutes of booking is noise.
    if (runAt.getTime() < Date.now() + 30 * 60_000) continue;
    await enqueue("booking.reminder", { bookingId: booking.id, hoursBefore: hours }, { runAt, dedupeKey: `reminder:${booking.id}:${hours}:${stamp}`, businessId: business.id, priority: 150 });
  }
}

export interface BookingInput {
  start: string;
  address: string;
  phone?: string;
  note?: string;
}

function parseStart(value: string): Date {
  const start = new Date(value);
  if (Number.isNaN(start.getTime())) throw badRequest("Choose one of the available times.", { start: "Choose one of the available times." });
  return start;
}

/**
 * Serialises bookings per business inside a transaction so two customers
 * cannot take the last place in the same window.
 */
async function lockBusiness(tx: DbOrTx, businessId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"booking:" + businessId}))`);
}

/** Books an arrival window for a lead. Throws a 409 when the window was just taken. */
export async function bookSlot(lead: Lead, input: BookingInput): Promise<Booking> {
  const business = await getBusiness(lead.businessId);
  if (!business) throw notFound();
  const settings = business.settings.booking;
  if (!settings.enabled) throw gone("Online booking is not available right now. Please call us instead.");
  const start = parseStart(input.start);
  const address = input.address.trim().slice(0, 240);
  const phone = normalizePhone(input.phone) ?? lead.phone;
  const fields: Record<string, string> = {};
  if (address.length < 5) fields.address = "Enter the street address for the visit.";
  if (settings.requirePhone && !phone) fields.phone = `Enter a phone number so ${business.profile.ownerName || business.name} can reach you on the day.`;
  if (Object.keys(fields).length) throw badRequest("Please check the highlighted fields.", fields);

  const db = await getDb();
  const service = lead.serviceId ? (await db.select().from(schema.services).where(eq(schema.services.id, lead.serviceId)))[0] : undefined;
  const kind: BookingKind = service?.bookingMode ?? "visit";

  // Read before the transaction: every query inside it must go through `tx`, or it waits on a second connection.
  const estimate = await latestEstimate(lead.id);
  const booking = await db.transaction(async (tx) => {
    await lockBusiness(tx, business.id);
    const [existing] = await tx.select().from(schema.bookings).where(and(eq(schema.bookings.leadId, lead.id), eq(schema.bookings.status, "confirmed")));
    if (existing) throw conflict("You already have a visit booked. Use the link in your confirmation email to change it.");
    const now = new Date();
    const busy = await busyTimes(business.id, new Date(now.getTime() - DAY_MS), new Date(now.getTime() + (settings.maxDaysAhead + 2) * DAY_MS), undefined, tx);
    const slot = isSlotAvailable({ settings, timezone: business.timezone, now, busy }, start);
    if (!slot) throw conflict("That time was just taken. Please pick another.");
    const [row] = await tx
      .insert(schema.bookings)
      .values({
        id: newId("bkg"),
        businessId: business.id,
        leadId: lead.id,
        estimateId: estimate?.id ?? null,
        kind,
        status: "confirmed",
        startsAt: slot.start,
        endsAt: slot.end,
        timezone: business.timezone,
        address,
        phone,
        customerNote: (input.note ?? "").trim().slice(0, 1000),
        manageToken: newToken(24),
      })
      .returning();
    await tx
      .update(schema.leads)
      .set({ status: "booked", phone: lead.phone ?? phone, addressLine: address, followUpStoppedAt: now, followUpStopReason: "booked", updatedAt: now })
      .where(eq(schema.leads.id, lead.id));
    return row;
  });

  await sendBookingEmails(business, lead, booking, "booked").catch((err) => log.error("booking emails failed", { error: String(err) }));
  await scheduleReminders(business, booking);
  await track({ businessId: business.id, type: "booking_created", leadId: lead.id, linkCode: lead.source.code ?? null, meta: { kind, hoursAhead: Math.round((booking.startsAt.getTime() - Date.now()) / HOUR_MS) } });
  return booking;
}

export async function bookingByToken(token: string): Promise<{ booking: Booking; lead: Lead; business: Business } | null> {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) return null;
  const db = await getDb();
  const [row] = await db
    .select({ booking: schema.bookings, lead: schema.leads })
    .from(schema.bookings)
    .innerJoin(schema.leads, eq(schema.leads.id, schema.bookings.leadId))
    .where(eq(schema.bookings.manageToken, token));
  if (!row) return null;
  const business = await getBusiness(row.booking.businessId);
  return business ? { ...row, business } : null;
}

/** Moves a confirmed booking to another open window. */
export async function rescheduleBooking(booking: Booking, lead: Lead, business: Business, startIso: string): Promise<Booking> {
  if (booking.status !== "confirmed") throw gone("This appointment can no longer be changed.");
  const start = parseStart(startIso);
  const settings = business.settings.booking;
  const db = await getDb();
  const updated = await db.transaction(async (tx) => {
    await lockBusiness(tx, business.id);
    const now = new Date();
    const busy = await busyTimes(business.id, new Date(now.getTime() - DAY_MS), new Date(now.getTime() + (settings.maxDaysAhead + 2) * DAY_MS), booking.id, tx);
    const slot = isSlotAvailable({ settings, timezone: business.timezone, now, busy }, start);
    if (!slot) throw conflict("That time was just taken. Please pick another.");
    const [row] = await tx.update(schema.bookings).set({ startsAt: slot.start, endsAt: slot.end, updatedAt: now }).where(eq(schema.bookings.id, booking.id)).returning();
    return row;
  });
  await sendBookingEmails(business, lead, updated, "rescheduled").catch((err) => log.error("reschedule emails failed", { error: String(err) }));
  await scheduleReminders(business, updated);
  await track({ businessId: business.id, type: "booking_rescheduled", leadId: lead.id });
  return updated;
}

/** Cancels a booking and frees its window. The lead goes back to having an open estimate. */
export async function cancelBooking(booking: Booking, lead: Lead, business: Business, opts: { reason?: string; by: "customer" | "business" }): Promise<Booking> {
  if (booking.status !== "confirmed") return booking;
  const db = await getDb();
  const now = new Date();
  const [updated] = await db
    .update(schema.bookings)
    .set({ status: "canceled", canceledAt: now, cancelReason: (opts.reason ?? "").trim().slice(0, 500) || null, updatedAt: now })
    .where(and(eq(schema.bookings.id, booking.id), eq(schema.bookings.status, "confirmed")))
    .returning();
  if (!updated) return booking;
  if (lead.status === "booked") await db.update(schema.leads).set({ status: "viewed", updatedAt: now }).where(eq(schema.leads.id, lead.id));
  await sendBookingEmails(business, lead, updated, "canceled", opts.by).catch((err) => log.error("cancel emails failed", { error: String(err) }));
  await track({ businessId: business.id, type: "booking_canceled", leadId: lead.id, meta: { by: opts.by } });
  return updated;
}

/** Confirmed appointments in a period, for the dashboard and the calendar feed. */
export async function listBookings(businessId: string, from: Date, to: Date): Promise<{ booking: Booking; lead: Lead }[]> {
  const db = await getDb();
  return db
    .select({ booking: schema.bookings, lead: schema.leads })
    .from(schema.bookings)
    .innerJoin(schema.leads, eq(schema.leads.id, schema.bookings.leadId))
    .where(and(eq(schema.bookings.businessId, businessId), gte(schema.bookings.startsAt, from), lte(schema.bookings.startsAt, to)))
    .orderBy(asc(schema.bookings.startsAt));
}
