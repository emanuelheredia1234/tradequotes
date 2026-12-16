import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { firstName } from "@/lib/format";
import { getDb, schema } from "../db/client";
import { appUrl } from "../env";
import { enqueue } from "../jobs/queue";
import { queueEmail } from "../email/send";
import { renderEmail } from "../email/render";
import { suppressionFor, unsubscribeLinks } from "../email/unsubscribe";
import { track } from "../analytics/events";
import { customerEmailBlocker, getBusiness } from "../businesses/service";
import { publicBusiness } from "../businesses/public";
import { emailBusinessFor, emailSlots, estimateContent, estimateUrl, insideSendingHours, reasonLine } from "./compose";
import { latestEstimate } from "./estimate-job";

type Step = number | "expiry";

/** Statuses in which a customer is still deciding; anything else ends the sequence. */
const OPEN_STATUSES = ["estimate_sent", "viewed"];

/**
 * Job: send one follow-up for an estimate that has not been booked. Every
 * reason to stay silent is checked at send time, because days may have passed
 * since the job was queued.
 */
export async function followUpJob(leadId: string, step: Step): Promise<Record<string, unknown>> {
  const db = await getDb();
  const [lead] = await db.select().from(schema.leads).where(eq(schema.leads.id, leadId));
  if (!lead) return { skipped: "lead not found" };
  if (lead.followUpStoppedAt || lead.emailOptOut) return { skipped: "follow-ups stopped" };
  if (!OPEN_STATUSES.includes(lead.status)) return { skipped: `lead is ${lead.status}` };

  const business = await getBusiness(lead.businessId);
  if (!business) return { skipped: "business not found" };
  const settings = business.settings.followUps;
  if (!settings.enabled) return { skipped: "follow-ups are off" };
  if (customerEmailBlocker(business)) return { skipped: "no mailing address" };

  const estimate = await latestEstimate(lead.id);
  if (!estimate || estimate.status !== "sent") return { skipped: "no sent estimate" };
  const now = new Date();
  if (estimate.validUntil && estimate.validUntil <= now) return { skipped: "estimate expired" };

  if (await suppressionFor(business.id, lead.email)) return { skipped: "address is suppressed" };

  // Never email at night: push the same step to the next allowed time instead.
  const allowed = insideSendingHours(now, business.timezone, settings.quietStart, settings.quietEnd);
  if (allowed.getTime() - now.getTime() > 60_000) {
    await enqueue("lead.follow_up", { leadId, step }, { runAt: allowed, dedupeKey: `followup:${leadId}:${step}:deferred`, businessId: business.id, priority: 200 });
    return { deferred: allowed.toISOString() };
  }

  const links = await unsubscribeLinks(lead.id);
  const pub = await publicBusiness(business, { photos: 1 });
  const emailStep = step === "expiry" ? "expiry" : (Math.max(1, Math.min(4, step)) as 1 | 2 | 3 | 4);
  const rendered = renderEmail("follow_up", {
    business: await emailBusinessFor(business),
    customerFirstName: firstName(lead.name),
    serviceName: lead.serviceName,
    estimateUrl: estimateUrl(lead),
    unsubscribeUrl: links.url,
    reason: reasonLine(business, lead),
    step: emailStep,
    estimate: estimateContent(business, lead, estimate),
    slots: await emailSlots(business, lead),
    review: pub.reviews[0] ?? null,
    photoUrl: pub.photos[0] ? appUrl() + pub.photos[0].url : null,
    notNowUrl: links.notNowUrl,
  });
  const id = await queueEmail({ kind: "follow_up", to: lead.email, fromName: business.name, replyTo: business.email, rendered, headers: links.headers, businessId: business.id, leadId: lead.id, dedupeKey: `followup:${lead.id}:${step}` });
  if (id) await track({ businessId: business.id, type: "follow_up_sent", leadId: lead.id, meta: { step: String(step) } });
  return { sent: Boolean(id) };
}

/** Ends the follow-up sequence for a lead (booked, closed, or the customer asked). */
export async function stopFollowUps(leadId: string, reason: string): Promise<void> {
  const db = await getDb();
  await db
    .update(schema.leads)
    .set({ followUpStoppedAt: new Date(), followUpStopReason: reason.slice(0, 80) })
    .where(and(eq(schema.leads.id, leadId), isNull(schema.leads.followUpStoppedAt)));
}
