import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { BookingDto, EstimateDto, EstimateView, SlotDto } from "@/lib/api";
import { firstName, formatDate } from "@/lib/format";
import { getDb, schema } from "../db/client";
import { kickJobs } from "../jobs/queue";
import { workerRunning } from "../jobs/worker";
import { track } from "../analytics/events";
import { getBusiness } from "../businesses/service";
import { publicBusiness } from "../businesses/public";
import { MAX_USEFUL_SPREAD } from "../estimate/engine";
import { appointmentLabel, openSlots, whenLabel } from "../booking/service";
import { quickPicks, type Slot } from "../booking/slots";
import { googleCalendarUrl } from "../booking/ics";
import type { Booking, Business, Estimate, Lead } from "../db/schema";
import { bookingManagePath } from "./compose";
import { latestEstimate } from "./estimate-job";
import { listLeadPhotos } from "./photos";
import { verifyUnsubscribeToken } from "../email/unsubscribe";

export async function leadByToken(token: string): Promise<{ lead: Lead; business: Business } | null> {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) return null;
  const db = await getDb();
  const [lead] = await db.select().from(schema.leads).where(eq(schema.leads.publicToken, token));
  if (!lead || lead.status === "spam") return null;
  const business = await getBusiness(lead.businessId);
  return business ? { lead, business } : null;
}

/**
 * The lead and business behind an unsubscribe link, or null when the link was
 * not issued by this app or its lead no longer exists. Spam-flagged leads are
 * included: an opt-out is honoured whoever asks.
 */
export async function leadByUnsubscribeToken(token: string): Promise<{ lead: Lead; business: Business } | null> {
  if (token.length > 200) return null;
  const leadId = await verifyUnsubscribeToken(token);
  if (!leadId) return null;
  const db = await getDb();
  const [lead] = await db.select().from(schema.leads).where(eq(schema.leads.id, leadId));
  if (!lead) return null;
  const business = await getBusiness(lead.businessId);
  return business ? { lead, business } : null;
}

export function slotDto(slot: Slot): SlotDto {
  return { start: slot.start.toISOString(), end: slot.end.toISOString(), day: slot.day, dayLabel: slot.dayLabel, timeLabel: slot.timeLabel, label: slot.label };
}

export function bookingDto(business: Business, lead: Lead, booking: Booking): BookingDto {
  const label = appointmentLabel(booking.kind, business.profile.freeEstimates);
  return {
    start: booking.startsAt.toISOString(),
    end: booking.endsAt.toISOString(),
    whenLabel: whenLabel(booking),
    address: booking.address,
    status: booking.status,
    managePath: bookingManagePath(booking),
    googleCalendarUrl: googleCalendarUrl({ start: booking.startsAt, end: booking.endsAt, title: `${label}: ${business.name}`, details: `${label} for ${lead.serviceName}`, location: booking.address }),
  };
}

function estimateDto(business: Business, lead: Lead, estimate: Estimate): EstimateDto {
  const spread = estimate.totalLowCents > 0 ? estimate.totalHighCents / estimate.totalLowCents : Infinity;
  return {
    lowCents: estimate.totalLowCents,
    highCents: estimate.totalHighCents,
    ballpark: estimate.confidence === "low" || spread > MAX_USEFUL_SPREAD,
    summary: estimate.summary,
    basedOn: lead.answers,
    assumptions: estimate.assumptions,
    included: estimate.included,
    canChange: estimate.exclusions,
    timeline: estimate.timeline,
    validUntil: estimate.validUntil?.toISOString() ?? null,
    validUntilLabel: estimate.validUntil ? formatDate(estimate.validUntil, business.timezone) : null,
    tiers: estimate.tiers,
    selectedTier: lead.tierKey ?? estimate.tiers.find((t) => t.selected)?.key ?? null,
    disclaimer: business.settings.estimate.disclaimer,
  };
}

export async function currentBooking(leadId: string): Promise<Booking | null> {
  const db = await getDb();
  const [booking] = await db
    .select()
    .from(schema.bookings)
    .where(and(eq(schema.bookings.leadId, leadId), eq(schema.bookings.status, "confirmed")))
    .orderBy(desc(schema.bookings.createdAt))
    .limit(1);
  return booking ?? null;
}

/**
 * Everything the customer's estimate page shows. `record` marks the estimate
 * as seen (first view only) and moves the lead along; polling calls pass false.
 */
export async function estimateView(lead: Lead, business: Business, opts: { record: boolean }): Promise<EstimateView> {
  const db = await getDb();
  // Without an always-on worker (serverless hosting) the page view itself gets the estimate job going.
  if (lead.status === "estimating" && !workerRunning()) kickJobs(["lead.estimate", "email.send"]);

  const estimate = lead.status === "estimating" ? null : await latestEstimate(lead.id);
  const ready = Boolean(estimate && estimate.status === "sent" && estimate.totalHighCents > 0);
  const status: EstimateView["status"] = lead.status === "estimating" ? "estimating" : ready ? "ready" : "review";

  if (opts.record && ready && estimate) {
    const now = new Date();
    await db
      .update(schema.estimates)
      .set({ viewCount: sql`${schema.estimates.viewCount} + 1`, firstViewedAt: estimate.firstViewedAt ?? now, shownAt: estimate.shownAt ?? now })
      .where(eq(schema.estimates.id, estimate.id));
    if (!estimate.firstViewedAt) {
      if (lead.status === "estimate_sent") await db.update(schema.leads).set({ status: "viewed", updatedAt: now }).where(and(eq(schema.leads.id, lead.id), eq(schema.leads.status, "estimate_sent")));
      await track({ businessId: business.id, type: "estimate_viewed", leadId: lead.id, linkCode: lead.source.code ?? null, meta: { secondsSinceRequest: Math.round((now.getTime() - lead.createdAt.getTime()) / 1000) } });
    }
  }

  const booking = await currentBooking(lead.id);
  const bookingSettings = business.settings.booking;
  const quick = bookingSettings.enabled && !booking && status !== "estimating" ? quickPicks(await openSlots(business), 3).map(slotDto) : [];
  const service = lead.serviceId ? (await db.select({ bookingMode: schema.services.bookingMode }).from(schema.services).where(eq(schema.services.id, lead.serviceId)))[0] : undefined;

  return {
    status,
    business: await publicBusiness(business, { photos: 3 }),
    customerFirstName: firstName(lead.name),
    serviceName: lead.serviceName,
    emergency: estimate?.flags.emergency ?? lead.emergency,
    estimate: ready && estimate ? estimateDto(business, lead, estimate) : null,
    booking: {
      enabled: bookingSettings.enabled,
      label: appointmentLabel(service?.bookingMode ?? "visit", business.profile.freeEstimates),
      visitMinutes: bookingSettings.visitMinutes,
      requirePhone: bookingSettings.requirePhone,
      existing: booking ? bookingDto(business, lead, booking) : null,
      quick,
    },
    contact: { phone: lead.phone ?? "", postalCode: lead.postalCode ?? "" },
    photoCount: (await listLeadPhotos(lead)).length,
  };
}
