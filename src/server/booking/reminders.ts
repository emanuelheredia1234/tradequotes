import "server-only";
import { eq } from "drizzle-orm";
import { firstName } from "@/lib/format";
import { getDb, schema } from "../db/client";
import { appUrl } from "../env";
import { queueEmail } from "../email/send";
import { renderEmail } from "../email/render";
import { getBusiness } from "../businesses/service";
import { bookingManagePath, contractorRecipients, emailBusinessFor, estimateUrl, leadDashboardUrl } from "../leads/compose";
import { whenLabel } from "./service";

/**
 * Job: remind the customer and the contractor of an upcoming appointment.
 * Does nothing when the booking was canceled or moved since the reminder was
 * scheduled (a moved booking schedules fresh reminders).
 */
export async function bookingReminderJob(bookingId: string, hoursBefore: number): Promise<Record<string, unknown>> {
  const db = await getDb();
  const [row] = await db
    .select({ booking: schema.bookings, lead: schema.leads })
    .from(schema.bookings)
    .innerJoin(schema.leads, eq(schema.leads.id, schema.bookings.leadId))
    .where(eq(schema.bookings.id, bookingId));
  if (!row) return { skipped: "booking not found" };
  const { booking, lead } = row;
  if (booking.status !== "confirmed") return { skipped: `booking is ${booking.status}` };

  // The job was queued for a specific start time; if the visit moved, this run is stale.
  const expectedRunAt = booking.startsAt.getTime() - hoursBefore * 3_600_000;
  if (Math.abs(Date.now() - expectedRunAt) > 2 * 3_600_000) return { skipped: "appointment time changed" };

  const business = await getBusiness(booking.businessId);
  if (!business) return { skipped: "business not found" };
  const emailBiz = await emailBusinessFor(business);
  const when = whenLabel(booking);
  const stamp = booking.startsAt.getTime();

  const customer = renderEmail("booking_reminder", {
    business: emailBiz,
    customerFirstName: firstName(lead.name),
    serviceName: lead.serviceName,
    estimateUrl: estimateUrl(lead),
    hoursBefore,
    whenLabel: when,
    address: booking.address,
    manageUrl: appUrl() + bookingManagePath(booking),
  });
  await queueEmail({ kind: "booking_reminder", to: lead.email, fromName: business.name, replyTo: business.email, rendered: customer, businessId: business.id, leadId: lead.id, dedupeKey: `reminder:${booking.id}:${hoursBefore}:${stamp}` });

  const [owner] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, business.ownerUserId));
  const contractor = renderEmail("contractor_reminder", {
    business: emailBiz,
    hoursBefore,
    leadName: lead.name,
    leadPhone: booking.phone ?? lead.phone,
    serviceName: lead.serviceName,
    whenLabel: when,
    address: booking.address,
    leadUrl: leadDashboardUrl(lead),
  });
  for (const to of contractorRecipients(business, owner?.email ?? null)) {
    await queueEmail({ kind: "contractor_reminder", to, fromName: "TradeQuotes", replyTo: lead.email, rendered: contractor, businessId: business.id, leadId: lead.id, dedupeKey: `contractor-reminder:${booking.id}:${hoursBefore}:${stamp}:${to}` });
  }
  return { sent: true };
}
