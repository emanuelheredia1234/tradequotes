import "server-only";
import { DateTime } from "luxon";
import { z } from "zod";
import { and, asc, desc, eq, gt, gte, inArray, lt, ne, sql, type SQL } from "drizzle-orm";
import {
  BOOKING_LIMITS,
  KIND_LABELS,
  type AgendaGroup,
  type AgendaGroupKey,
  type Appointment,
  type BookableLead,
  type BookingFormContext,
  type BookingAction,
  type BookingActionResult,
  type CalendarLinks,
  type CreateBookingRequest,
  type CreateBookingResult,
  type JobsOverview,
  type LeadAppointment,
  type Overlap,
  type WeekView,
  AGENDA_GROUP_LABELS,
} from "@/lib/dto/bookings";
import type { SlotsResponse } from "@/lib/api";
import { firstName, formatAddress, formatClock, formatDay, formatPhone, formatWindow, normalizePhone, telHref } from "@/lib/format";
import { newId, newToken } from "@/lib/ids";
import type { BookingKind, BookingStatus, LeadStatus } from "@/lib/types";
import { getDb, schema, type DbOrTx } from "../db/client";
import type { Booking, Business, Lead } from "../db/schema";
import { appUrl } from "../env";
import { badRequest, conflict, notFound } from "../http/errors";
import { enqueue } from "../jobs/queue";
import { queueEmail } from "../email/send";
import { renderEmail } from "../email/render";
import type { EmailAttachment } from "../email/types";
import { track } from "../analytics/events";
import { logger } from "../log";
import { timezoneLabel } from "../settings/operations";
import { bookingManagePath, contractorRecipients, emailBusinessFor, estimateUrl, leadDashboardUrl, rangeText } from "../leads/compose";
import { latestEstimate } from "../leads/estimate-job";
import { slotDto } from "../leads/view";
import { appointmentLabel, bookSlot, cancelBooking, listBookings, openSlots, rescheduleBooking } from "./service";
import { groupByDay } from "./slots";
import { bookingIcs, calendarFeed, googleCalendarUrl, type IcsEvent } from "./ics";

/**
 * The contractor's side of booking: the Jobs agenda, marking how a visit went,
 * booking a customer by hand and the private calendar feed. Customer-facing
 * booking, rescheduling and cancelling stay in `service.ts`; everything here
 * goes through it wherever it offers what is needed.
 */

const log = logger("booking-dashboard");

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const FALLBACK_ZONE = "America/New_York";
const BOOKING_ID = /^bkg_[A-Za-z0-9]{6,40}$/;
const LEAD_ID = /^led_[A-Za-z0-9]{6,40}$/;
const CALENDAR_TOKEN = /^[A-Za-z0-9_-]{16,80}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Requests that can still get an appointment. */
const BOOKABLE_STATUSES: LeadStatus[] = ["new", "estimating", "needs_review", "estimate_sent", "viewed", "booked"];
const CLOSED_STATUSES: LeadStatus[] = ["won", "lost", "spam"];
/** How far back the Past tab and the calendar feed look. */
const PAST_DAYS = 30;
const FEED_AHEAD_DAYS = 120;
const AGENDA_LIMIT = 300;

type Row = { booking: Booking; lead: Lead };
type Range = { lowCents: number; highCents: number };

// ───────────────────────────── Time in the business zone ─────────────────────────────

/** The business zone, or US Eastern when the stored one cannot be read (the same fallback as availability). */
function zoneOf(timezone: string): string {
  return DateTime.local().setZone(timezone).isValid ? timezone : FALLBACK_ZONE;
}

function localDay(date: Date, zone: string): string {
  return DateTime.fromJSDate(date, { zone }).toISODate() ?? date.toISOString().slice(0, 10);
}

function startOfLocalDay(now: Date, zone: string): DateTime {
  return DateTime.fromJSDate(now, { zone }).startOf("day");
}

function mapsUrl(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

// ───────────────────────────── Reading appointments ─────────────────────────────

/** Current estimate range per request: the newest version that is not superseded and has a price. */
async function rangesFor(businessId: string, leadIds: string[]): Promise<Map<string, Range>> {
  const ranges = new Map<string, Range>();
  if (!leadIds.length) return ranges;
  const db = await getDb();
  const rows = await db
    .select({ leadId: schema.estimates.leadId, low: schema.estimates.totalLowCents, high: schema.estimates.totalHighCents })
    .from(schema.estimates)
    .where(and(eq(schema.estimates.businessId, businessId), inArray(schema.estimates.leadId, [...new Set(leadIds)]), ne(schema.estimates.status, "superseded")))
    .orderBy(desc(schema.estimates.version));
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.leadId)) continue;
    seen.add(row.leadId);
    if (row.high > 0) ranges.set(row.leadId, { lowCents: row.low, highCents: row.high });
  }
  return ranges;
}

function toAppointment({ booking, lead }: Row, zone: string, today: string, range: Range | null): Appointment {
  const window = formatWindow(booking.startsAt, booking.endsAt, zone);
  const phone = booking.phone ?? lead.phone;
  const day = localDay(booking.startsAt, zone);
  return {
    id: booking.id,
    leadId: lead.id,
    kind: booking.kind,
    status: booking.status,
    start: booking.startsAt.toISOString(),
    end: booking.endsAt.toISOString(),
    day,
    dayLabel: window.day,
    timeLabel: window.time,
    customerName: lead.name,
    serviceName: lead.serviceName,
    range,
    address: booking.address,
    mapsUrl: booking.address ? mapsUrl(booking.address) : null,
    phone: phone ? formatPhone(phone) : null,
    phoneHref: telHref(phone),
    note: booking.customerNote,
    cancelReason: booking.cancelReason,
    started: day <= today,
    passed: day < today,
  };
}

async function toAppointments(business: Business, rows: Row[], now: Date): Promise<Appointment[]> {
  const zone = zoneOf(business.timezone);
  const today = localDay(now, zone);
  const ranges = await rangesFor(business.id, rows.map((r) => r.lead.id));
  return rows.map((row) => toAppointment(row, zone, today, ranges.get(row.lead.id) ?? null));
}

async function selectRows(businessId: string, where: SQL | undefined, order: "asc" | "desc", limit = AGENDA_LIMIT): Promise<Row[]> {
  const db = await getDb();
  return db
    .select({ booking: schema.bookings, lead: schema.leads })
    .from(schema.bookings)
    .innerJoin(schema.leads, and(eq(schema.leads.id, schema.bookings.leadId), eq(schema.leads.businessId, businessId)))
    .where(and(eq(schema.bookings.businessId, businessId), where))
    .orderBy(order === "asc" ? asc(schema.bookings.startsAt) : desc(schema.bookings.startsAt))
    .limit(limit);
}

/** One of this business's appointments. Another business's id answers exactly like one that never existed. */
async function ownBooking(businessId: string, bookingId: string): Promise<Row> {
  if (!BOOKING_ID.test(bookingId)) throw notFound("That appointment was not found.");
  const [row] = await selectRows(businessId, eq(schema.bookings.id, bookingId), "asc", 1);
  if (!row) throw notFound("That appointment was not found.");
  return row;
}

async function appointmentById(business: Business, bookingId: string, now = new Date()): Promise<Appointment> {
  const [appointment] = await toAppointments(business, [await ownBooking(business.id, bookingId)], now);
  return appointment;
}

// ───────────────────────────── Agenda ─────────────────────────────

/**
 * Upcoming appointments in the order a contractor reads a diary: today,
 * tomorrow, the rest of this week (weeks run Monday to Sunday) and later.
 * Days are business-local, so a visit at 11 pm in Honolulu is on the day the
 * contractor sees on the wall clock there, whatever day it is in UTC.
 */
export function groupAgenda(items: Appointment[], timezone: string, now: Date): AgendaGroup[] {
  const zone = zoneOf(timezone);
  const today = DateTime.fromJSDate(now, { zone }).startOf("day");
  const todayIso = today.toISODate();
  const tomorrowIso = today.plus({ days: 1 }).toISODate();
  const weekEndIso = today.endOf("week").toISODate();
  const groups = new Map<AgendaGroupKey, Appointment[]>();
  for (const item of [...items].sort((a, b) => a.start.localeCompare(b.start))) {
    const key: AgendaGroupKey = item.day === todayIso ? "today" : item.day === tomorrowIso ? "tomorrow" : weekEndIso && item.day <= weekEndIso && todayIso && item.day > todayIso ? "week" : "later";
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const order: AgendaGroupKey[] = ["today", "tomorrow", "week", "later"];
  return order.filter((key) => groups.has(key)).map((key) => ({ key, label: AGENDA_GROUP_LABELS[key], items: groups.get(key) ?? [] }));
}

/** Appointments from today on (canceled ones left out), grouped for the agenda, with the numbers shown above it. */
export async function jobsAgenda(business: Business, now = new Date()): Promise<{ overview: JobsOverview; groups: AgendaGroup[] }> {
  const zone = zoneOf(business.timezone);
  const dayStart = startOfLocalDay(now, zone);
  const rows = await selectRows(business.id, and(gte(schema.bookings.startsAt, dayStart.toJSDate()), ne(schema.bookings.status, "canceled")), "asc");
  const items = await toAppointments(business, rows, now);
  const groups = groupAgenda(items, zone, now);

  const todayIso = dayStart.toISODate() ?? "";
  const weekEndIso = dayStart.endOf("week").toISODate() ?? "";
  const settings = business.settings.booking;
  const slots = settings.enabled ? await openSlots(business, { now }) : [];
  const next = slots[0] ?? null;

  const db = await getDb();
  const [unmarked] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(schema.bookings)
    .where(
      and(
        eq(schema.bookings.businessId, business.id),
        eq(schema.bookings.status, "confirmed"),
        lt(schema.bookings.startsAt, dayStart.toJSDate()),
        gte(schema.bookings.startsAt, dayStart.minus({ days: PAST_DAYS }).toJSDate()),
      ),
    );

  return {
    overview: {
      todayCount: items.filter((i) => i.day === todayIso).length,
      weekCount: items.filter((i) => i.day >= todayIso && i.day <= weekEndIso).length,
      bookingEnabled: settings.enabled,
      nextOpenLabel: next?.label ?? null,
      // The same test as nextOpenSlot(input, 48): nothing open, or the soonest opening more than two days out.
      noOpenSoon: settings.enabled && (!next || next.start.getTime() > now.getTime() + 48 * HOUR_MS),
      unmarkedCount: unmarked?.count ?? 0,
      timezoneLabel: timezoneLabel(zone),
    },
    groups,
  };
}

/** The last 30 days before today, newest first, canceled ones included so the history is complete. */
export async function pastAppointments(business: Business, now = new Date()): Promise<Appointment[]> {
  const zone = zoneOf(business.timezone);
  const dayStart = startOfLocalDay(now, zone);
  const rows = await selectRows(business.id, and(lt(schema.bookings.startsAt, dayStart.toJSDate()), gte(schema.bookings.startsAt, dayStart.minus({ days: PAST_DAYS }).toJSDate())), "desc");
  return toAppointments(business, rows, now);
}

/** Monday of the week holding `week` (yyyy-mm-dd), or of the current week when it is missing or unreadable. */
export function weekStart(week: string | undefined, timezone: string, now: Date): DateTime {
  const zone = zoneOf(timezone);
  const current = DateTime.fromJSDate(now, { zone }).startOf("week");
  if (!week || !/^\d{4}-\d{2}-\d{2}$/.test(week)) return current;
  const asked = DateTime.fromISO(week, { zone });
  // Far-off weeks have nothing to show and would only let a crafted URL scan the table.
  if (!asked.isValid || Math.abs(asked.diff(current, "days").days) > 400) return current;
  return asked.startOf("week");
}

function weekLabel(start: DateTime): string {
  const end = start.plus({ days: 6 });
  const startText = start.toFormat("LLL d");
  const endText = end.month === start.month ? end.toFormat("d") : end.toFormat("LLL d");
  return `${startText} – ${endText}, ${end.year}`;
}

/** Seven day columns for the desktop week view. */
export async function weekView(business: Business, week: string | undefined, now = new Date()): Promise<WeekView> {
  const zone = zoneOf(business.timezone);
  const start = weekStart(week, zone, now);
  const end = start.plus({ weeks: 1 });
  const rows = await selectRows(business.id, and(gte(schema.bookings.startsAt, start.toJSDate()), lt(schema.bookings.startsAt, end.toJSDate()), ne(schema.bookings.status, "canceled")), "asc");
  const items = await toAppointments(business, rows, now);
  const todayIso = localDay(now, zone);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = start.plus({ days: index });
    const day = date.toISODate() ?? "";
    return { day, weekday: date.toFormat("ccc"), dateLabel: date.toFormat("LLL d"), isToday: day === todayIso, items: items.filter((i) => i.day === day) };
  });
  const current = DateTime.fromJSDate(now, { zone }).startOf("week");
  return {
    start: start.toISODate() ?? "",
    label: weekLabel(start),
    previous: start.minus({ weeks: 1 }).toISODate() ?? "",
    next: end.toISODate() ?? "",
    isCurrent: start.equals(current),
    days,
  };
}

export const rangeQuerySchema = z
  .strictObject({
    from: z.iso.date({ error: "Give the first day as yyyy-mm-dd." }),
    to: z.iso.date({ error: "Give the last day as yyyy-mm-dd." }),
  })
  .refine((q) => q.from <= q.to, { error: "The last day must not be before the first." });

export type RangeQuery = z.infer<typeof rangeQuerySchema>;

const MAX_RANGE_DAYS = 92;

/** Every appointment starting on the business-local days from `from` to `to` inclusive, soonest first. */
export async function appointmentsBetween(business: Business, query: RangeQuery, now = new Date()): Promise<Appointment[]> {
  const zone = zoneOf(business.timezone);
  const from = DateTime.fromISO(query.from, { zone }).startOf("day");
  const to = DateTime.fromISO(query.to, { zone }).plus({ days: 1 }).startOf("day");
  if (!from.isValid || !to.isValid) throw badRequest("Those dates could not be read.");
  if (to.diff(from, "days").days > MAX_RANGE_DAYS) throw badRequest(`Ask for at most ${MAX_RANGE_DAYS} days at a time.`);
  const rows = await selectRows(business.id, and(gte(schema.bookings.startsAt, from.toJSDate()), lt(schema.bookings.startsAt, to.toJSDate())), "asc");
  return toAppointments(business, rows, now);
}

// ───────────────────────────── Open windows ─────────────────────────────

/** Open windows for the contractor's pickers. `excludeBookingId` frees the window of the appointment being moved. */
export async function contractorSlots(business: Business, excludeBookingId?: string): Promise<SlotsResponse> {
  if (excludeBookingId) await ownBooking(business.id, excludeBookingId);
  const slots = await openSlots(business, { excludeBookingId });
  return {
    days: groupByDay(slots).map((d) => ({ day: d.day, dayLabel: d.dayLabel, slots: d.slots.map(slotDto) })),
    timezoneLabel: timezoneLabel(zoneOf(business.timezone)),
  };
}

// ───────────────────────────── Requests that can be booked ─────────────────────────────

function leadAddress(lead: Lead): string {
  // A booking stores the whole street address in addressLine, ZIP included; adding the parts again would repeat them.
  return lead.addressLine && (!lead.postalCode || lead.addressLine.includes(lead.postalCode)) ? lead.addressLine : formatAddress(lead);
}

function bookable(lead: Lead, kind: BookingKind, zone: string): BookableLead {
  return {
    id: lead.id,
    name: lead.name,
    serviceName: lead.serviceName,
    kindLabel: KIND_LABELS[kind],
    // A ZIP code alone is no address to drive to; the contractor fills in the street.
    address: lead.addressLine ? leadAddress(lead) : "",
    postalCode: lead.postalCode,
    phone: lead.phone ? formatPhone(lead.phone) : "",
    // With the clock time, so two requests from the same person on the same day can be told apart in the picker.
    receivedLabel: `Received ${formatDay(lead.createdAt, zone)} at ${formatClock(lead.createdAt, zone)}`,
  };
}

const hasConfirmedBooking = sql`exists (select 1 from bookings b where b.lead_id = ${schema.leads.id} and b.status = 'confirmed')`;

/** Open requests with no confirmed appointment, newest first: the choices for "Add appointment". */
export async function bookableLeads(business: Business): Promise<BookableLead[]> {
  const db = await getDb();
  const zone = zoneOf(business.timezone);
  const rows = await db
    .select({ lead: schema.leads, kind: schema.services.bookingMode })
    .from(schema.leads)
    .leftJoin(schema.services, and(eq(schema.services.id, schema.leads.serviceId), eq(schema.services.businessId, business.id)))
    .where(and(eq(schema.leads.businessId, business.id), inArray(schema.leads.status, BOOKABLE_STATUSES), sql`not ${hasConfirmedBooking}`))
    .orderBy(desc(schema.leads.createdAt))
    .limit(100);
  return rows.map((r) => bookable(r.lead, r.kind ?? "visit", zone));
}

/** The appointment card on a request: its confirmed appointment, else the latest one that took place, and whether a time can be booked. */
export async function leadAppointment(business: Business, leadId: string, now = new Date()): Promise<LeadAppointment | null> {
  if (!LEAD_ID.test(leadId)) return null;
  const db = await getDb();
  const [found] = await db
    .select({ lead: schema.leads, kind: schema.services.bookingMode })
    .from(schema.leads)
    .leftJoin(schema.services, and(eq(schema.services.id, schema.leads.serviceId), eq(schema.services.businessId, business.id)))
    .where(and(eq(schema.leads.id, leadId), eq(schema.leads.businessId, business.id)));
  if (!found) return null;
  const rows = await db
    .select({ booking: schema.bookings, lead: schema.leads })
    .from(schema.bookings)
    .innerJoin(schema.leads, eq(schema.leads.id, schema.bookings.leadId))
    .where(and(eq(schema.bookings.leadId, leadId), eq(schema.bookings.businessId, business.id), ne(schema.bookings.status, "canceled")))
    // A confirmed appointment comes first; otherwise the most recent one, so a mistaken mark can still be undone.
    .orderBy(sql`(${schema.bookings.status} = 'confirmed') desc`, desc(schema.bookings.startsAt))
    .limit(1);
  const [appointment] = await toAppointments(business, rows, now);
  const canBook = (!appointment || appointment.status !== "confirmed") && !CLOSED_STATUSES.includes(found.lead.status);
  return {
    appointment: appointment ?? null,
    bookable: canBook ? bookable(found.lead, found.kind ?? "visit", zoneOf(business.timezone)) : null,
    context: bookingFormContext(business, now),
  };
}

export function bookingFormContext(business: Business, now = new Date()): BookingFormContext {
  const zone = zoneOf(business.timezone);
  return {
    bookingEnabled: business.settings.booking.enabled,
    requirePhone: business.settings.booking.requirePhone,
    timezoneLabel: timezoneLabel(zone),
    today: localDay(now, zone),
  };
}

// ───────────────────────────── Shared with service.ts ─────────────────────────────
//
// service.ts keeps these private. They are repeated here, unchanged in
// behaviour, for the appointment the contractor books at a time of their own.

/** The same per-business lock as service.ts, so hand bookings queue behind customer bookings and the reverse. */
async function lockBusiness(tx: DbOrTx, businessId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"booking:" + businessId}))`);
}

async function scheduleReminders(business: Business, booking: Booking): Promise<void> {
  const stamp = booking.startsAt.getTime();
  for (const hours of business.settings.followUps.reminderHours.slice(0, 3)) {
    const runAt = new Date(booking.startsAt.getTime() - hours * HOUR_MS);
    if (runAt.getTime() < Date.now() + 30 * 60_000) continue;
    await enqueue("booking.reminder", { bookingId: booking.id, hoursBefore: hours }, { runAt, dedupeKey: `reminder:${booking.id}:${hours}:${stamp}`, businessId: business.id, priority: 150 });
  }
}

/**
 * The calendar file for one side of the appointment. The customer's copy links
 * to their manage page; the contractor's copy links to the request instead,
 * because the manage link acts as the customer (a cancel made there would be
 * reported to the customer as their own).
 */
function bookedAttachment(business: Business, lead: Lead, booking: Booking, label: string, organizerEmail: string | null, side: "customer" | "contractor"): EmailAttachment {
  const link = side === "customer" ? `${appUrl()}${bookingManagePath(booking)}` : leadDashboardUrl(lead);
  const lines = [`${label} for ${lead.serviceName}`, `Customer: ${lead.name}`, (booking.phone ?? lead.phone) ? `Phone: ${formatPhone(booking.phone ?? lead.phone)}` : "", booking.customerNote ? `Note: ${booking.customerNote}` : "", `${side === "customer" ? "Manage" : "Request"}: ${link}`];
  const ics = bookingIcs({
    uid: `${booking.id}@tradequotes`,
    start: booking.startsAt,
    end: booking.endsAt,
    summary: side === "customer" ? `${label}: ${business.name}` : `${label}: ${lead.name}`,
    description: lines.filter(Boolean).join("\n"),
    location: booking.address,
    organizerName: business.name,
    // As in service.ts: calendar apps may ignore later changes without an organizer, so the owner stands in for a missing business address.
    organizerEmail,
    url: link,
    sequence: 0,
  });
  return { filename: "appointment.ics", contentType: "text/calendar; charset=utf-8; method=PUBLISH", contentBase64: Buffer.from(ics, "utf8").toString("base64") };
}

/**
 * Confirmation emails for a time the contractor typed in. Such a time is a
 * start and an end, not an arrival window, so it is written as "9–11 am"
 * without "arrives", and the business's usual visit length is left out: the
 * window already says how long it takes.
 */
async function sendBookedEmails(business: Business, lead: Lead, booking: Booking): Promise<void> {
  const label = appointmentLabel(booking.kind, business.profile.freeEstimates);
  const emailBiz = await emailBusinessFor(business);
  const when = formatWindow(booking.startsAt, booking.endsAt, booking.timezone).full;
  const stamp = booking.updatedAt.getTime();
  const db = await getDb();
  const [owner] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, business.ownerUserId));
  const organizerEmail = business.email ?? owner?.email ?? null;
  const customerFile = bookedAttachment(business, lead, booking, label, organizerEmail, "customer");
  const customerCalendarText = `${label} for ${lead.serviceName}\nManage: ${appUrl()}${bookingManagePath(booking)}`;

  const customer = renderEmail("booking_confirmed", {
    business: emailBiz,
    customerFirstName: firstName(lead.name),
    serviceName: lead.serviceName,
    estimateUrl: estimateUrl(lead),
    appointmentLabel: label,
    whenLabel: when,
    address: booking.address,
    visitMinutes: 0,
    manageUrl: appUrl() + bookingManagePath(booking),
    googleCalendarUrl: googleCalendarUrl({ start: booking.startsAt, end: booking.endsAt, title: `${label}: ${business.name}`, details: customerCalendarText, location: booking.address }),
    rescheduled: false,
  });
  await queueEmail({ kind: "booking_confirmed", to: lead.email, fromName: business.name, replyTo: business.email, rendered: customer, attachments: [customerFile], businessId: business.id, leadId: lead.id, dedupeKey: `booking:${booking.id}:${stamp}` });

  if (!business.settings.notifications.newBooking) return;
  const rendered = renderEmail("contractor_booking", {
    business: emailBiz,
    change: "booked",
    leadName: lead.name,
    leadPhone: booking.phone ?? lead.phone,
    serviceName: lead.serviceName,
    appointmentLabel: label,
    whenLabel: when,
    address: booking.address,
    customerNote: booking.customerNote,
    rangeText: rangeText(await latestEstimate(lead.id)),
    leadUrl: leadDashboardUrl(lead),
  });
  const contractorFile = bookedAttachment(business, lead, booking, label, organizerEmail, "contractor");
  for (const to of contractorRecipients(business, owner?.email ?? null)) {
    await queueEmail({ kind: "contractor_booking", to, fromName: "TradeQuotes", replyTo: lead.email, rendered, attachments: [contractorFile], businessId: business.id, leadId: lead.id, dedupeKey: `contractor-booking:${booking.id}:booked:${stamp}:${to}` });
  }
}

/**
 * Removes reminders still waiting for this appointment, except those for the
 * start in `keepStart`. The reminder job would skip them anyway; removing them
 * keeps the queue honest about what will be sent.
 */
async function dropReminders(bookingId: string, keepStart?: Date): Promise<void> {
  const db = await getDb();
  const conditions = [eq(schema.jobs.type, "booking.reminder"), eq(schema.jobs.status, "queued"), sql`${schema.jobs.payload}->>'bookingId' = ${bookingId}`];
  if (keepStart) conditions.push(sql`${schema.jobs.dedupeKey} not like ${`%:${keepStart.getTime()}`}`);
  await db.delete(schema.jobs).where(and(...conditions));
}

// ───────────────────────────── Booking by hand ─────────────────────────────

const clockError = "Enter the start time, for example 09:30.";

export const createBookingSchema = z.strictObject({
  leadId: z.string().regex(LEAD_ID, { error: "Choose the request this appointment is for." }),
  time: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("slot"), start: z.iso.datetime({ offset: true, error: "Choose one of the open times." }) }),
    z.strictObject({
      type: z.literal("custom"),
      date: z.iso.date({ error: "Enter the day of the appointment." }),
      time: z.string().regex(CLOCK, { error: clockError }),
      minutes: z
        .int({ error: "Choose how long it takes." })
        .min(BOOKING_LIMITS.minMinutes, { error: `Make it at least ${BOOKING_LIMITS.minMinutes} minutes.` })
        .max(BOOKING_LIMITS.maxMinutes, { error: "Make it 12 hours or less." }),
    }),
  ]),
  address: z
    .string()
    .trim()
    .min(5, { error: "Enter the street address for the visit." })
    .max(BOOKING_LIMITS.address, { error: `Keep the address under ${BOOKING_LIMITS.address} characters.` }),
  phone: z.string().trim().max(BOOKING_LIMITS.phone, { error: "Enter a phone number." }).optional(),
  note: z.string().trim().max(BOOKING_LIMITS.note, { error: `Keep the note under ${BOOKING_LIMITS.note} characters.` }).optional(),
  allowOverlap: z.boolean().optional(),
}) satisfies z.ZodType<CreateBookingRequest>;

async function ownLead(businessId: string, leadId: string): Promise<Lead> {
  const db = await getDb();
  const [lead] = await db
    .select()
    .from(schema.leads)
    .where(and(eq(schema.leads.id, leadId), eq(schema.leads.businessId, businessId)));
  if (!lead) throw notFound("That request was not found.");
  return lead;
}

async function confirmedFor(leadId: string, tx?: DbOrTx): Promise<Booking | null> {
  const db = tx ?? (await getDb());
  const [booking] = await db
    .select()
    .from(schema.bookings)
    .where(and(eq(schema.bookings.leadId, leadId), eq(schema.bookings.status, "confirmed")))
    .limit(1);
  return booking ?? null;
}

function alreadyBooked(lead: Lead, booking: Booking, zone: string): Error {
  const window = formatWindow(booking.startsAt, booking.endsAt, zone);
  return conflict(`${lead.name} already has an appointment on ${window.full}. Move or cancel that one instead.`);
}

/** The instant a business-local date and clock time names, refusing a time the clocks skip. */
function localInstant(date: string, time: string, zone: string): DateTime {
  const local = DateTime.fromISO(`${date}T${time}`, { zone });
  if (!local.isValid) throw badRequest("Please check the highlighted fields.", { "time.date": "Enter the day of the appointment." });
  // Luxon moves a time inside the spring-forward gap to the next real one; the contractor should choose, not us.
  if (local.toFormat("yyyy-MM-dd'T'HH:mm") !== `${date}T${time}`) {
    throw badRequest("Please check the highlighted fields.", { "time.time": "The clocks change at that time on this day. Choose another start time." });
  }
  return local;
}

/** Confirmed appointments of the business in progress at any moment of [start, end). */
async function overlapsWith(business: Business, start: Date, end: Date, zone: string): Promise<Overlap[]> {
  const db = await getDb();
  const rows = await db
    .select({ booking: schema.bookings, name: schema.leads.name })
    .from(schema.bookings)
    .innerJoin(schema.leads, eq(schema.leads.id, schema.bookings.leadId))
    .where(and(eq(schema.bookings.businessId, business.id), eq(schema.bookings.status, "confirmed"), lt(schema.bookings.startsAt, end), gt(schema.bookings.endsAt, start)))
    .orderBy(asc(schema.bookings.startsAt));
  return rows.map((r) => ({ customerName: r.name, whenLabel: formatWindow(r.booking.startsAt, r.booking.endsAt, zone).full }));
}

/**
 * Books an appointment for one of the business's open requests: an open
 * window through bookSlot, or a time the contractor typed in. A typed time may
 * overlap other appointments (the contractor knows their own day), but only
 * after they have seen which ones.
 */
export async function bookForLead(business: Business, input: CreateBookingRequest, now = new Date()): Promise<CreateBookingResult> {
  const zone = zoneOf(business.timezone);
  const lead = await ownLead(business.id, input.leadId);
  if (CLOSED_STATUSES.includes(lead.status)) throw conflict("This request is closed. Reopen it before booking a time.");
  const existing = await confirmedFor(lead.id);
  if (existing) throw alreadyBooked(lead, existing, zone);

  const phone = input.phone ? normalizePhone(input.phone) : null;
  if (input.phone && !phone) throw badRequest("Please check the highlighted fields.", { phone: "Enter a phone number with its area code." });
  const address = input.address.trim();
  const note = (input.note ?? "").trim();

  if (input.time.type === "slot") {
    if (!business.settings.booking.enabled) throw conflict("Online booking is off, so there are no open times. Choose another time instead.");
    if (business.settings.booking.requirePhone && !phone && !lead.phone) {
      throw badRequest("Please check the highlighted fields.", { phone: "Your booking settings ask for a phone number. Enter the customer's number." });
    }
    const booking = await bookSlot(lead, { start: input.time.start, address, phone: phone ?? undefined, note });
    return { status: "booked", appointment: await appointmentById(business, booking.id, now) };
  }

  const local = localInstant(input.time.date, input.time.time, zone);
  const start = local.toJSDate();
  const end = local.plus({ minutes: input.time.minutes }).toJSDate();
  if (start.getTime() <= now.getTime()) throw badRequest("Please check the highlighted fields.", { "time.time": "That time has passed. Choose a time later than now." });
  if (start.getTime() > now.getTime() + BOOKING_LIMITS.maxDaysAhead * DAY_MS) throw badRequest("Please check the highlighted fields.", { "time.date": "Choose a day within the next year." });

  if (!input.allowOverlap) {
    const overlaps = await overlapsWith(business, start, end, zone);
    if (overlaps.length) return { status: "overlap", overlaps };
  }

  const db = await getDb();
  const service = lead.serviceId ? (await db.select({ mode: schema.services.bookingMode }).from(schema.services).where(and(eq(schema.services.id, lead.serviceId), eq(schema.services.businessId, business.id))))[0] : undefined;
  const kind: BookingKind = service?.mode ?? "visit";
  const estimate = await latestEstimate(lead.id);
  const booking = await db.transaction(async (tx) => {
    await lockBusiness(tx, business.id);
    const taken = await confirmedFor(lead.id, tx);
    if (taken) throw alreadyBooked(lead, taken, zone);
    const stamp = new Date();
    const [row] = await tx
      .insert(schema.bookings)
      .values({
        id: newId("bkg"),
        businessId: business.id,
        leadId: lead.id,
        estimateId: estimate?.id ?? null,
        kind,
        status: "confirmed",
        startsAt: start,
        endsAt: end,
        timezone: zone,
        address,
        phone: phone ?? lead.phone,
        customerNote: note,
        manageToken: newToken(24),
      })
      .returning();
    await tx
      .update(schema.leads)
      .set({ status: "booked", phone: lead.phone ?? phone, addressLine: address, followUpStoppedAt: stamp, followUpStopReason: "booked", updatedAt: stamp })
      .where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, business.id)));
    return row;
  });

  await sendBookedEmails(business, lead, booking).catch((err) => log.error("booking emails failed", { error: String(err) }));
  await scheduleReminders(business, booking);
  await track({ businessId: business.id, type: "booking_created", leadId: lead.id, linkCode: lead.source.code ?? null, meta: { kind, hoursAhead: Math.round((start.getTime() - Date.now()) / HOUR_MS), byBusiness: true } });
  return { status: "booked", appointment: await appointmentById(business, booking.id, now) };
}

// ───────────────────────────── Changing an appointment ─────────────────────────────

export const bookingActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("complete") }),
  z.strictObject({ action: z.literal("no_show") }),
  z.strictObject({ action: z.literal("undo") }),
  z.strictObject({ action: z.literal("reschedule"), start: z.iso.datetime({ offset: true, error: "Choose one of the open times." }) }),
  z.strictObject({ action: z.literal("cancel"), reason: z.string().trim().max(BOOKING_LIMITS.reason, { error: `Keep the message under ${BOOKING_LIMITS.reason} characters.` }).optional() }),
]) satisfies z.ZodType<BookingAction>;

const NOT_CONFIRMED: Record<Exclude<BookingStatus, "confirmed">, string> = {
  canceled: "This appointment was canceled.",
  completed: "This appointment is already marked as done.",
  no_show: "This appointment is already marked as a no-show.",
};

/** Returns false when the appointment already had that mark, so a second tap (or a second person) changes nothing. */
async function markOutcome(business: Business, row: Row, status: "completed" | "no_show", now: Date): Promise<boolean> {
  const { booking, lead } = row;
  if (booking.status === status) return false;
  if (booking.status !== "confirmed") throw conflict(NOT_CONFIRMED[booking.status]);
  const zone = zoneOf(business.timezone);
  if (localDay(booking.startsAt, zone) > localDay(now, zone)) throw conflict("This appointment has not happened yet. Mark it on the day.");
  const db = await getDb();
  const [updated] = await db
    .update(schema.bookings)
    .set({ status, updatedAt: now })
    .where(and(eq(schema.bookings.id, booking.id), eq(schema.bookings.businessId, business.id), eq(schema.bookings.status, "confirmed")))
    .returning({ id: schema.bookings.id });
  if (!updated) throw conflict("This appointment just changed. Reload the page to see it.");
  // Nobody was home, so the request is open again and belongs with the others waiting on the customer.
  if (status === "no_show" && lead.status === "booked") {
    await db.update(schema.leads).set({ status: "viewed", updatedAt: now }).where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, business.id), eq(schema.leads.status, "booked")));
  }
  // A visit marked on its day can still have a reminder waiting for later that day; it must not go out.
  await dropReminders(booking.id);
  return true;
}

/** Returns false when the mark was already undone. */
async function undoOutcome(business: Business, row: Row, now: Date): Promise<boolean> {
  const { booking, lead } = row;
  if (booking.status === "confirmed") return false;
  if (booking.status !== "completed" && booking.status !== "no_show") throw conflict("A canceled appointment cannot be brought back. Book a new time instead.");
  const zone = zoneOf(business.timezone);
  const db = await getDb();
  await db.transaction(async (tx) => {
    await lockBusiness(tx, business.id);
    const other = await confirmedFor(lead.id, tx);
    if (other) throw alreadyBooked(lead, other, zone);
    const [updated] = await tx
      .update(schema.bookings)
      .set({ status: "confirmed", updatedAt: now })
      .where(and(eq(schema.bookings.id, booking.id), eq(schema.bookings.businessId, business.id), eq(schema.bookings.status, booking.status)))
      .returning({ id: schema.bookings.id });
    if (!updated) throw conflict("This appointment just changed. Reload the page to see it.");
    if (booking.status === "no_show") {
      await tx.update(schema.leads).set({ status: "booked", updatedAt: now }).where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, business.id), eq(schema.leads.status, "viewed")));
    }
  });
  // Marking dropped the reminders; a mark undone before the visit gets back the ones still ahead.
  await scheduleReminders(business, booking);
  return true;
}

/**
 * Applies one of the Jobs actions. Moving and cancelling go through
 * service.ts, which emails the customer; marking a visit done never touches
 * the estimate.
 */
export async function applyBookingAction(business: Business, bookingId: string, input: BookingAction, now = new Date()): Promise<BookingActionResult> {
  const row = await ownBooking(business.id, bookingId);
  let changed = true;
  switch (input.action) {
    case "complete":
      changed = await markOutcome(business, row, "completed", now);
      break;
    case "no_show":
      changed = await markOutcome(business, row, "no_show", now);
      break;
    case "undo":
      changed = await undoOutcome(business, row, now);
      break;
    case "reschedule": {
      if (row.booking.status !== "confirmed") throw conflict(NOT_CONFIRMED[row.booking.status]);
      const moved = await rescheduleBooking(row.booking, row.lead, business, input.start);
      await dropReminders(moved.id, moved.startsAt);
      break;
    }
    case "cancel": {
      // Canceling twice (a double tap, or two people at once) is not an error, and the customer is emailed only once.
      if (row.booking.status === "canceled") {
        changed = false;
        break;
      }
      if (row.booking.status !== "confirmed") throw conflict(NOT_CONFIRMED[row.booking.status]);
      const zone = zoneOf(business.timezone);
      if (localDay(row.booking.startsAt, zone) < localDay(now, zone)) throw conflict("This appointment's day has passed. Mark it as done or as a no-show instead.");
      const canceled = await cancelBooking(row.booking, row.lead, business, { reason: input.reason, by: "business" });
      // cancelBooking hands back the row unchanged when someone else canceled it a moment earlier.
      changed = canceled.status === "canceled";
      await dropReminders(row.booking.id);
      break;
    }
  }
  return { appointment: await appointmentById(business, bookingId, now), changed };
}

// ───────────────────────────── Calendar subscription ─────────────────────────────

export function calendarLinks(business: Pick<Business, "calendarToken">): CalendarLinks {
  const url = `${appUrl()}/api/calendar/${business.calendarToken}.ics`;
  return { url, webcalUrl: url.replace(/^https?:/, "webcal:") };
}

/** Issues a new secret address; calendars still using the old one stop receiving updates. */
export async function resetCalendarLink(business: Business): Promise<CalendarLinks> {
  const db = await getDb();
  const [row] = await db
    .update(schema.businesses)
    .set({ calendarToken: newToken(24), updatedAt: new Date() })
    .where(eq(schema.businesses.id, business.id))
    .returning({ calendarToken: schema.businesses.calendarToken });
  if (!row) throw notFound();
  return calendarLinks(row);
}

function feedEvent(business: Business, row: Row, range: Range | null): IcsEvent {
  const { booking, lead } = row;
  const kind = KIND_LABELS[booking.kind];
  const phone = booking.phone ?? lead.phone;
  const lines = [
    `${kind} for ${lead.serviceName}`,
    phone ? `Phone: ${formatPhone(phone)}` : "",
    range ? `Estimate: ${rangeText({ totalLowCents: range.lowCents, totalHighCents: range.highCents })}` : "",
    booking.customerNote ? `Note: ${booking.customerNote}` : "",
    booking.status === "completed" ? "Marked as done." : booking.status === "no_show" ? "Marked as a no-show." : "",
    `Request: ${leadDashboardUrl(lead)}`,
  ];
  return {
    uid: `${booking.id}@tradequotes`,
    start: booking.startsAt,
    end: booking.endsAt,
    summary: `${kind}: ${lead.name}`,
    description: lines.filter(Boolean).join("\n"),
    location: booking.address,
    organizerName: business.name,
    // The contractor is the one subscribing; an organizer address would make some apps treat each entry as an invitation.
    organizerEmail: null,
    url: leadDashboardUrl(lead),
    // Grows with every change, as in the emailed calendar files, so subscribed apps replace their copy.
    sequence: Math.floor((booking.updatedAt.getTime() - booking.createdAt.getTime()) / 1000),
  };
}

/**
 * The private calendar feed behind a calendar address, or null for an
 * address that is unknown or was reset. Holds appointments from 30 days back
 * to 120 days ahead; canceled ones drop out.
 */
export async function calendarFeedForToken(rawToken: string, now = new Date()): Promise<string | null> {
  const token = rawToken.replace(/\.ics$/i, "");
  if (!CALENDAR_TOKEN.test(token)) return null;
  const db = await getDb();
  const [business] = await db.select().from(schema.businesses).where(eq(schema.businesses.calendarToken, token));
  if (!business) return null;
  const rows = (await listBookings(business.id, new Date(now.getTime() - PAST_DAYS * DAY_MS), new Date(now.getTime() + FEED_AHEAD_DAYS * DAY_MS))).filter(
    (row) => row.booking.status !== "canceled" && row.lead.businessId === business.id,
  );
  const ranges = await rangesFor(business.id, rows.map((r) => r.lead.id));
  return calendarFeed(`${business.name} appointments`, rows.map((row) => feedEvent(business, row, ranges.get(row.lead.id) ?? null)));
}
