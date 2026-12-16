import "server-only";
import { DateTime } from "luxon";
import { formatDate, formatRange } from "@/lib/format";
import { appUrl } from "../env";
import { emailBusiness } from "../email/business";
import type { EmailBusiness, EmailSlot, EstimateContent } from "../email/types";
import { logoPath } from "../businesses/public";
import { openSlots } from "../booking/service";
import { quickPicks } from "../booking/slots";
import type { Business, Estimate, Lead } from "../db/schema";

/** Shared pieces used when composing lead-related emails and pages. */

export const estimatePath = (lead: Pick<Lead, "publicToken">) => `/e/${lead.publicToken}`;
export const estimateUrl = (lead: Pick<Lead, "publicToken">) => appUrl() + estimatePath(lead);
export const leadDashboardUrl = (lead: Pick<Lead, "id">) => `${appUrl()}/app/leads/${lead.id}`;
export const bookingManagePath = (booking: { manageToken: string }) => `/b/${booking.manageToken}`;

export { TIMING_LABELS } from "@/lib/labels";

export async function emailBusinessFor(business: Business): Promise<EmailBusiness> {
  const logo = await logoPath(business);
  return emailBusiness(business, logo ? appUrl() + logo : null);
}

/** The estimate in the shape emails render. */
export function estimateContent(business: Business, lead: Lead, estimate: Estimate): EstimateContent {
  return {
    lowCents: estimate.totalLowCents,
    highCents: estimate.totalHighCents,
    summary: estimate.summary,
    basedOn: lead.answers,
    included: estimate.included,
    canChange: estimate.exclusions,
    timeline: estimate.timeline,
    validUntil: estimate.validUntil ? formatDate(estimate.validUntil, business.timezone) : "",
    tiers: estimate.tiers,
    disclaimer: business.settings.estimate.disclaimer,
  };
}

export function rangeText(estimate: Pick<Estimate, "totalLowCents" | "totalHighCents"> | null): string | null {
  if (!estimate || estimate.totalHighCents <= 0) return null;
  return formatRange(estimate.totalLowCents, estimate.totalHighCents);
}

/** Up to three soonest openings as deep links into the estimate page. */
export async function emailSlots(business: Business, lead: Lead, count = 3): Promise<EmailSlot[]> {
  if (!business.settings.booking.enabled) return [];
  const slots = quickPicks(await openSlots(business), count);
  return slots.map((slot) => ({ label: slot.label, url: `${estimateUrl(lead)}?slot=${encodeURIComponent(slot.start.toISOString())}#book` }));
}

/** "You're receiving this because you asked Acme Roofing for an estimate on Jan 5, 2027." */
export function reasonLine(business: Business, lead: Lead): string {
  return `You're receiving this because you asked ${business.name} for an estimate on ${formatDate(lead.createdAt, business.timezone)}.`;
}

/** Who gets the contractor-side notifications for a business. */
export function contractorRecipients(business: Business, ownerEmail: string | null): string[] {
  const all = [business.email, ownerEmail, ...business.settings.notifications.emails]
    .map((e) => e?.trim().toLowerCase())
    .filter((e): e is string => Boolean(e && /.+@.+\..+/.test(e)));
  return [...new Set(all)];
}

/**
 * Moves a send time into the business's allowed hours: mail due at night goes
 * out shortly after the quiet period ends instead.
 */
export function insideSendingHours(when: Date, timezone: string, quietStart: number, quietEnd: number): Date {
  const local = DateTime.fromJSDate(when, { zone: timezone });
  if (!local.isValid) return when;
  const start = Math.max(0, Math.min(23, quietStart));
  const end = Math.max(start + 1, Math.min(24, quietEnd));
  if (local.hour < start) return local.set({ hour: start, minute: 30, second: 0, millisecond: 0 }).toJSDate();
  if (local.hour >= end) return local.plus({ days: 1 }).set({ hour: start, minute: 30, second: 0, millisecond: 0 }).toJSDate();
  return when;
}
