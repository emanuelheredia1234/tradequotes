import "server-only";
import { and, asc, count, desc, eq, gte, isNull, lt, ne, notInArray, sql } from "drizzle-orm";
import { DateTime, IANAZone } from "luxon";
import type { Appointment, NeedsYou, WaitingLead } from "@/components/overview/types";
import { formatWindow } from "@/lib/format";
import type { LeadStatus } from "@/lib/types";
import { appointmentLabel } from "../booking/service";
import { getDb, schema } from "../db/client";
import type { Business, Lead } from "../db/schema";

/** A reply within this many minutes counts as quick; after that the request is flagged. */
export const QUICK_REPLY_MINUTES = 15;
const SHOWN = 5;
const CLOSED: LeadStatus[] = ["won", "lost", "spam"];
const L = schema.leads;

/** "12 min", "3 hours", "2 days": how long a request has waited. */
export function waitedLabel(minutes: number): string {
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${Math.floor(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `${days} days`;
}

function waiting(lead: Pick<Lead, "id" | "name" | "serviceName" | "createdAt" | "emergency">, now: Date): WaitingLead {
  const minutes = Math.max(0, (now.getTime() - lead.createdAt.getTime()) / 60_000);
  return { id: lead.id, name: lead.name, serviceName: lead.serviceName, waited: waitedLabel(minutes), overdue: minutes > QUICK_REPLY_MINUTES, emergency: lead.emergency };
}

const leadColumns = { id: L.id, name: L.name, serviceName: L.serviceName, createdAt: L.createdAt, emergency: L.emergency };

/**
 * What needs the contractor today: estimates waiting for their review, new
 * requests nobody has opened yet (with how long they have waited), and the
 * appointments of today and tomorrow in the business time zone.
 */
export async function needsYou(business: Pick<Business, "id" | "timezone" | "profile">, now: Date = new Date()): Promise<NeedsYou> {
  const db = await getDb();
  const zone = IANAZone.isValidZone(business.timezone) ? business.timezone : "UTC";
  const today = DateTime.fromJSDate(now, { zone }).startOf("day");
  const tomorrow = today.plus({ days: 1 });
  const after = today.plus({ days: 2 });

  const reviewWhere = and(eq(L.businessId, business.id), eq(L.status, "needs_review"));
  const unopenedWhere = and(eq(L.businessId, business.id), isNull(L.firstActionAt), notInArray(L.status, [...CLOSED, "needs_review"]));

  const [review, [reviewCount], unopened, [unopenedCount], [anyLead], bookings] = await Promise.all([
    // Oldest first: the one that has waited longest is the one to send now.
    db.select(leadColumns).from(L).where(reviewWhere).orderBy(asc(L.createdAt), asc(L.id)).limit(SHOWN),
    db.select({ n: count() }).from(L).where(reviewWhere),
    // Newest first: a fresh request is the one a quick call still wins.
    db.select(leadColumns).from(L).where(unopenedWhere).orderBy(desc(L.createdAt), desc(L.id)).limit(SHOWN),
    db.select({ n: count() }).from(L).where(unopenedWhere),
    db.select({ id: L.id }).from(L).where(and(eq(L.businessId, business.id), ne(L.status, "spam"))).limit(1),
    db
      .select({
        id: schema.bookings.id,
        leadId: schema.bookings.leadId,
        kind: schema.bookings.kind,
        startsAt: schema.bookings.startsAt,
        endsAt: schema.bookings.endsAt,
        timezone: schema.bookings.timezone,
        address: schema.bookings.address,
        name: L.name,
        serviceName: L.serviceName,
        city: L.city,
      })
      .from(schema.bookings)
      .innerJoin(L, and(eq(L.id, schema.bookings.leadId), eq(L.businessId, schema.bookings.businessId)))
      .where(
        and(
          eq(schema.bookings.businessId, business.id),
          eq(schema.bookings.status, "confirmed"),
          // Visits that already ended today are done; the ones still to come or under way are shown.
          gte(schema.bookings.endsAt, now),
          gte(schema.bookings.startsAt, sql`${today.toJSDate().toISOString()}::timestamptz`),
          lt(schema.bookings.startsAt, sql`${after.toJSDate().toISOString()}::timestamptz`),
        ),
      )
      .orderBy(asc(schema.bookings.startsAt)),
  ]);

  const appointments: Appointment[] = bookings.map((b) => {
    const window = formatWindow(b.startsAt, b.endsAt, zone);
    return {
      id: b.id,
      leadId: b.leadId,
      name: b.name,
      serviceName: b.serviceName,
      kindLabel: appointmentLabel(b.kind, business.profile.freeEstimates),
      day: b.startsAt.getTime() < tomorrow.toMillis() ? "today" : "tomorrow",
      timeLabel: window.time,
      place: b.city?.trim() || b.address.split(",")[0]?.trim() || "",
    };
  });

  return {
    review: review.map((lead) => waiting(lead, now)),
    reviewCount: reviewCount?.n ?? 0,
    unopened: unopened.map((lead) => waiting(lead, now)),
    unopenedCount: unopenedCount?.n ?? 0,
    appointments,
    noRequestsEver: !anyLead,
  };
}
