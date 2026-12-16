import "server-only";
import { and, desc, eq, ne } from "drizzle-orm";
import sharp from "sharp";
import { firstName, formatAddress } from "@/lib/format";
import { newId } from "@/lib/ids";
import { getDb, schema } from "../db/client";
import { enqueue } from "../jobs/queue";
import type { JobContext } from "../jobs/types";
import type { AiImage } from "../ai/client";
import { buildEstimate, ruleEstimate, type EstimateDraft, type EstimateInput } from "../estimate/build";
import { activeServices, customerEmailBlocker, getBusiness } from "../businesses/service";
import { badRequest } from "../http/errors";
import { getPack, pricedService } from "../trades";
import { listLeadPhotos } from "./photos";
import { readAsset } from "../media/assets";
import { queueEmail } from "../email/send";
import { renderEmail } from "../email/render";
import { unsubscribeLinks } from "../email/unsubscribe";
import { track } from "../analytics/events";
import { errorMessage, logger } from "../log";
import type { Business, Estimate, Lead } from "../db/schema";
import {
  TIMING_LABELS,
  contractorRecipients,
  emailBusinessFor,
  emailSlots,
  estimateContent,
  estimateUrl,
  insideSendingHours,
  leadDashboardUrl,
  rangeText,
  reasonLine,
} from "./compose";

const log = logger("estimate-job");
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

async function loadLead(leadId: string): Promise<{ lead: Lead; business: Business } | null> {
  const db = await getDb();
  const [lead] = await db.select().from(schema.leads).where(eq(schema.leads.id, leadId));
  if (!lead) return null;
  const business = await getBusiness(lead.businessId);
  return business ? { lead, business } : null;
}

export async function latestEstimate(leadId: string): Promise<Estimate | null> {
  const db = await getDb();
  const [estimate] = await db
    .select()
    .from(schema.estimates)
    .where(and(eq(schema.estimates.leadId, leadId), ne(schema.estimates.status, "superseded")))
    .orderBy(desc(schema.estimates.version))
    .limit(1);
  return estimate ?? null;
}

/** Customer photos, shrunk for the vision model. */
async function photosForModel(lead: Lead): Promise<AiImage[]> {
  const out: AiImage[] = [];
  for (const asset of (await listLeadPhotos(lead)).slice(0, 4)) {
    try {
      const data = await readAsset(asset);
      if (!data) continue;
      const jpeg = await sharp(data).resize({ width: 1280, height: 1280, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
      out.push({ data: jpeg, mediaType: "image/jpeg" });
    } catch (err) {
      log.warn("skipped an unreadable lead photo", { error: errorMessage(err) });
    }
  }
  return out;
}

async function estimateInput(lead: Lead, business: Business): Promise<EstimateInput> {
  const services = await activeServices(business.id);
  const service = lead.serviceId ? (services.find((s) => s.id === lead.serviceId) ?? null) : null;
  const pack = getPack(business.tradeId);
  const answers = Object.fromEntries(lead.answers.map((a) => [a.key, a.value]));
  return {
    businessName: business.name,
    tradeName: pack.name,
    location: formatAddress({ city: business.city, region: business.region }),
    settings: business.settings.estimate,
    emergencyKeywords: pack.emergencyKeywords,
    service: service ? { ...pricedService(service), durationHint: service.durationHint, urgent: service.urgent, description: service.description } : null,
    serviceName: lead.serviceName,
    priceBook: services.map((s) => ({ ...pricedService(s), description: s.description })),
    answers,
    description: lead.description,
    timing: lead.timing,
    photos: await photosForModel(lead),
  };
}

async function saveDraft(lead: Lead, business: Business, draft: EstimateDraft): Promise<Estimate> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const [last] = await tx.select({ version: schema.estimates.version }).from(schema.estimates).where(eq(schema.estimates.leadId, lead.id)).orderBy(desc(schema.estimates.version)).limit(1);
    await tx.update(schema.estimates).set({ status: "superseded", updatedAt: new Date() }).where(and(eq(schema.estimates.leadId, lead.id), ne(schema.estimates.status, "superseded")));
    const [estimate] = await tx
      .insert(schema.estimates)
      .values({
        id: newId("est"),
        businessId: business.id,
        leadId: lead.id,
        version: (last?.version ?? 0) + 1,
        status: "pending_review",
        lineItems: draft.lineItems,
        totalLowCents: draft.totalLowCents,
        totalHighCents: draft.totalHighCents,
        summary: draft.summary,
        assumptions: draft.assumptions,
        included: draft.included,
        exclusions: draft.exclusions,
        tiers: draft.tiers,
        timeline: draft.timeline,
        validUntil: new Date(Date.now() + business.settings.estimate.validDays * DAY_MS),
        confidence: draft.confidence,
        flags: draft.flags,
        source: draft.source,
        aiMeta: draft.aiMeta,
      })
      .returning();
    await tx.update(schema.leads).set({ emergency: draft.flags.emergency, updatedAt: new Date() }).where(eq(schema.leads.id, lead.id));
    return estimate;
  });
}

/** Queues the follow-up sequence for an estimate that was just sent. Each step re-checks whether it is still wanted when it runs. */
export async function scheduleFollowUps(lead: Lead, business: Business, estimate: Estimate): Promise<void> {
  const settings = business.settings.followUps;
  if (!settings.enabled || !estimate.sentAt) return;
  const steps = settings.stepsHours.slice(0, 4);
  let last = estimate.sentAt.getTime();
  for (let i = 0; i < steps.length; i++) {
    const due = insideSendingHours(new Date(estimate.sentAt.getTime() + steps[i] * HOUR_MS), business.timezone, settings.quietStart, settings.quietEnd);
    if (estimate.validUntil && due >= estimate.validUntil) break;
    last = due.getTime();
    await enqueue("lead.follow_up", { leadId: lead.id, step: i + 1 }, { runAt: due, dedupeKey: `followup:${lead.id}:${i + 1}`, businessId: business.id, priority: 200 });
  }
  if (settings.expiryReminder && estimate.validUntil) {
    const due = insideSendingHours(new Date(estimate.validUntil.getTime() - 2 * DAY_MS), business.timezone, settings.quietStart, settings.quietEnd);
    if (due.getTime() > last + DAY_MS) {
      await enqueue("lead.follow_up", { leadId: lead.id, step: "expiry" }, { runAt: due, dedupeKey: `followup:${lead.id}:expiry`, businessId: business.id, priority: 200 });
    }
  }
}

/**
 * Emails an estimate to the customer and marks it sent. Safe to call twice:
 * the email is keyed by the estimate id.
 */
export async function deliverEstimate(estimateId: string): Promise<void> {
  const db = await getDb();
  const [estimate] = await db.select().from(schema.estimates).where(eq(schema.estimates.id, estimateId));
  if (!estimate || estimate.status === "superseded") return;
  const loaded = await loadLead(estimate.leadId);
  if (!loaded) return;
  const { lead, business } = loaded;
  if (estimate.totalHighCents <= 0) throw badRequest("Add a price before sending this estimate.");
  const blocker = customerEmailBlocker(business);
  if (blocker) throw badRequest(blocker);

  const links = await unsubscribeLinks(lead.id);
  const rendered = renderEmail("estimate_ready", {
    business: await emailBusinessFor(business),
    customerFirstName: firstName(lead.name),
    serviceName: lead.serviceName,
    estimateUrl: estimateUrl(lead),
    unsubscribeUrl: links.url,
    reason: reasonLine(business, lead),
    estimate: estimateContent(business, lead, estimate),
    slots: await emailSlots(business, lead),
    emergency: estimate.flags.emergency,
    bookingEnabled: business.settings.booking.enabled,
  });
  const sentAt = estimate.sentAt ?? new Date();
  await db.transaction(async (tx) => {
    await queueEmail(
      { kind: "estimate_ready", to: lead.email, fromName: business.name, replyTo: business.email, rendered, headers: links.headers, businessId: business.id, leadId: lead.id, dedupeKey: `estimate:${estimate.id}` },
      tx,
    );
    await tx.update(schema.estimates).set({ status: "sent", sentAt, updatedAt: new Date() }).where(eq(schema.estimates.id, estimate.id));
    // Never move a lead backwards (it may already be booked).
    if (["new", "estimating", "needs_review"].includes(lead.status)) {
      await tx.update(schema.leads).set({ status: "estimate_sent", updatedAt: new Date() }).where(eq(schema.leads.id, lead.id));
    }
  });
  await scheduleFollowUps(lead, business, { ...estimate, sentAt });
  await track({ businessId: business.id, type: "estimate_sent", leadId: lead.id, meta: { source: estimate.source, confidence: estimate.confidence } });
}

/** Tells the customer a person will send the exact estimate (review mode, low confidence, or no matching service). */
async function sendRequestReceived(lead: Lead, business: Business, emergency: boolean): Promise<void> {
  const links = await unsubscribeLinks(lead.id);
  const rendered = renderEmail("request_received", {
    business: await emailBusinessFor(business),
    customerFirstName: firstName(lead.name),
    serviceName: lead.serviceName,
    estimateUrl: estimateUrl(lead),
    unsubscribeUrl: links.url,
    reason: reasonLine(business, lead),
    slots: await emailSlots(business, lead),
    emergency,
    bookingEnabled: business.settings.booking.enabled,
  });
  await queueEmail({ kind: "request_received", to: lead.email, fromName: business.name, replyTo: business.email, rendered, headers: links.headers, businessId: business.id, leadId: lead.id, dedupeKey: `received:${lead.id}` });
}

async function notifyContractor(lead: Lead, business: Business, estimate: Estimate | null, estimateStatus: "sent" | "review" | "pending"): Promise<void> {
  if (!business.settings.notifications.newLead) return;
  const db = await getDb();
  const [owner] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, business.ownerUserId));
  const photoCount = (await listLeadPhotos(lead)).length;
  const platform = lead.source.platform;
  const rendered = renderEmail("contractor_new_lead", {
    business: await emailBusinessFor(business),
    leadName: lead.name,
    leadEmail: lead.email,
    leadPhone: lead.phone,
    serviceName: lead.serviceName,
    timingLabel: TIMING_LABELS[lead.timing],
    location: lead.postalCode ?? "",
    answers: lead.answers,
    description: lead.description,
    photoCount,
    rangeText: rangeText(estimate),
    estimateStatus,
    reviewReasons: estimate?.flags.reviewReasons ?? [],
    emergency: estimate?.flags.emergency ?? lead.emergency,
    leadUrl: leadDashboardUrl(lead),
    sourceLabel: platform ? platform.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : null,
  });
  for (const to of contractorRecipients(business, owner?.email ?? null)) {
    await queueEmail({ kind: "contractor_new_lead", to, fromName: "TradeQuotes", replyTo: lead.email, rendered, businessId: business.id, leadId: lead.id, dedupeKey: `newlead:${lead.id}:${to}` });
  }
}

/** Job: prepare the estimate for a new request, send it (or hold it for review) and alert the contractor. */
export async function estimateLeadJob(leadId: string, ctx?: JobContext): Promise<Record<string, unknown>> {
  const loaded = await loadLead(leadId);
  if (!loaded) return { skipped: "lead not found" };
  const { lead, business } = loaded;
  if (lead.status !== "estimating") return { skipped: `lead is ${lead.status}` };

  await ctx?.progress(15, "Reading the request");
  const built = await buildEstimate(await estimateInput(lead, business));
  // Without a mailing address no estimate email may go out; the contractor sees why on the lead.
  const blocker = customerEmailBlocker(business);
  const draft: EstimateDraft = blocker ? { ...built, holdForReview: true, flags: { ...built.flags, reviewReasons: [...built.flags.reviewReasons, blocker] } } : built;
  await ctx?.progress(70, "Preparing the estimate");
  const estimate = await saveDraft(lead, business, draft);
  const db = await getDb();

  if (draft.priced && !draft.holdForReview) {
    await deliverEstimate(estimate.id);
    await notifyContractor(lead, business, estimate, "sent");
    return { status: "sent", source: draft.source };
  }
  await db.update(schema.leads).set({ status: "needs_review", updatedAt: new Date() }).where(eq(schema.leads.id, lead.id));
  if (!blocker) await sendRequestReceived(lead, business, draft.flags.emergency);
  await notifyContractor(lead, business, estimate, "review");
  return { status: "review", reasons: draft.flags.reviewReasons };
}

/**
 * Last resort when the estimate job failed for good: build a price-book-only
 * estimate, or at least acknowledge the request, so no lead is ever left
 * without an answer.
 */
export async function estimateGaveUp(leadId: string, error: string): Promise<void> {
  const loaded = await loadLead(leadId);
  if (!loaded || loaded.lead.status !== "estimating") return;
  const { lead, business } = loaded;
  log.error("estimate job gave up; falling back", { leadId, error });
  const db = await getDb();
  let estimate: Estimate | null = null;
  try {
    const input = await estimateInput({ ...lead }, business);
    estimate = await saveDraft(lead, business, ruleEstimate({ ...input, photos: [] }));
  } catch (err) {
    log.error("fallback estimate failed", { leadId, error: errorMessage(err) });
  }
  await db.update(schema.leads).set({ status: "needs_review", updatedAt: new Date() }).where(eq(schema.leads.id, lead.id));
  try {
    if (!customerEmailBlocker(business)) await sendRequestReceived(lead, business, lead.emergency);
    await notifyContractor(lead, business, estimate, "review");
  } catch (err) {
    log.error("could not send fallback notifications", { leadId, error: errorMessage(err) });
  }
}
