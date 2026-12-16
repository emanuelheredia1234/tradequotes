import "server-only";
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import type { LeadSubmission } from "@/lib/api";
import { newId, newToken } from "@/lib/ids";
import { normalizePhone } from "@/lib/format";
import { getDb, schema } from "../db/client";
import { badRequest, tooManyRequests } from "../http/errors";
import { enqueue } from "../jobs/queue";
import { claimDraftPhotos } from "../media/assets";
import { resolveSource } from "../links/service";
import { track } from "../analytics/events";
import { resubscribe } from "../email/unsubscribe";
import { hashIp } from "../security/secret";
import { isDevLoopback, rateLimit } from "../security/rate-limit";
import { describeAnswers, validateAnswers } from "../estimate/engine";
import { activeServices } from "../businesses/service";
import { consentText } from "../businesses/public";
import { pricedService } from "../trades";
import { logger } from "../log";
import type { Business, Lead } from "../db/schema";

const log = logger("leads");

const answerValue = z.union([z.string().max(500), z.number(), z.boolean()]);

export const leadSubmissionSchema = z.object({
  slug: z.string().min(1).max(64),
  serviceKey: z.string().max(64).nullable(),
  customService: z.string().trim().max(80).optional(),
  answers: z.record(z.string().max(64), answerValue).default({}),
  description: z.string().trim().max(3000).default(""),
  timing: z.enum(["asap", "two_weeks", "flexible", "researching"]).default("flexible"),
  postalCode: z
    .string()
    .trim()
    .regex(/^\d{5}(-\d{4})?$/, { error: "Enter a 5-digit ZIP code." }),
  name: z.string().trim().min(2, { error: "Enter your name." }).max(80),
  email: z.email({ error: "Enter a valid email address." }).trim().max(160),
  phone: z.string().trim().max(32).optional(),
  photoIds: z.array(z.string().max(40)).max(8).default([]),
  draftKey: z
    .string()
    .regex(/^[A-Za-z0-9_-]{16,64}$/)
    .optional(),
  src: z.string().max(32).optional(),
  utm: z
    .object({ source: z.string().max(80).optional(), medium: z.string().max(80).optional(), campaign: z.string().max(120).optional(), content: z.string().max(120).optional() })
    .optional(),
  referrer: z.string().max(500).optional(),
  visitorId: z.string().max(64).optional(),
  consentText: z.string().max(600).default(""),
  website: z.string().max(200).optional(),
  elapsedMs: z.number().min(0).default(0),
}) satisfies z.ZodType<LeadSubmission, unknown>;

export interface IntakeContext {
  ip: string;
  userAgent: string | null;
}

export interface IntakeResult {
  /** Null when the submission was silently dropped as spam. */
  lead: Lead | null;
}

/** A homeowner comparing several contractors on this platform stays well under this. */
export const MAX_REQUESTS_PER_INBOX_PER_DAY = 10;
/** Many times a busy contractor's real volume; past it the form is being driven by a script. */
export const MAX_REQUESTS_PER_BUSINESS_PER_HOUR = 60;

/** Bots fill hidden fields and submit within a second or two of loading the page. */
function looksAutomated(input: LeadSubmission): boolean {
  return Boolean(input.website && input.website.trim()) || input.elapsedMs < 2500;
}

/**
 * Stores a quote request and starts the estimate. Validation errors come back
 * per field; suspected bots get a success response and nothing is stored.
 */
export async function createLead(business: Business, input: LeadSubmission, ctx: IntakeContext): Promise<IntakeResult> {
  if (looksAutomated(input)) {
    log.info("dropped automated submission", { businessId: business.id });
    return { lead: null };
  }
  const ipLimit = rateLimit("lead-ip", ctx.ip, { limit: 8, windowMs: 60 * 60_000 });
  if (!ipLimit.ok) throw tooManyRequests(ipLimit.retryAfterSeconds);

  const db = await getDb();
  const email = input.email.toLowerCase();
  const fields: Record<string, string> = {};

  const services = await activeServices(business.id);
  const service = input.serviceKey ? (services.find((s) => s.key === input.serviceKey) ?? null) : null;
  if (input.serviceKey && !service) fields.serviceKey = "Choose one of the listed services.";
  if (!service && !input.customService?.trim() && !input.description.trim()) fields.description = "Tell us briefly what you need.";

  const validated = service ? validateAnswers(pricedService(service), input.answers) : { answers: {}, errors: {} };
  for (const [key, message] of Object.entries(validated.errors)) fields[`answers.${key}`] = message;

  const phone = normalizePhone(input.phone);
  if (input.phone?.trim() && !phone) fields.phone = "Enter a valid phone number, or leave it blank.";
  if (business.settings.form.requirePhone && !phone) fields.phone = "Enter a phone number so we can reach you.";
  if (Object.keys(fields).length) throw badRequest("Please check the highlighted answers.", fields);

  // One person asking the same business again and again in a day is a mistake or abuse, not new demand.
  // Repeated local test runs against the dev server are neither.
  const capped = !isDevLoopback(ctx.ip);
  const dayAgo = new Date(Date.now() - 24 * 60 * 60_000);
  const [recent] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.leads)
    .where(and(eq(schema.leads.businessId, business.id), eq(schema.leads.email, email), gt(schema.leads.createdAt, dayAgo)));
  if (capped && (recent?.n ?? 0) >= 4) throw tooManyRequests(3600);

  // The per-address limits above key on a header a client controls (see clientIp), so two more limits
  // hold whatever address a sender claims. Each request makes the app email whoever is named in it:
  // one inbox may be named this often across every business here, and one business takes this many
  // requests an hour (each also costs an estimate run and a notification to the contractor).
  const [sameInbox] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.leads)
    .where(and(eq(schema.leads.email, email), gt(schema.leads.createdAt, dayAgo)));
  if (capped && (sameInbox?.n ?? 0) >= MAX_REQUESTS_PER_INBOX_PER_DAY) throw tooManyRequests(3600);
  const hourAgo = new Date(Date.now() - 60 * 60_000);
  const [sameBusiness] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.leads)
    .where(and(eq(schema.leads.businessId, business.id), gt(schema.leads.createdAt, hourAgo)));
  if (capped && (sameBusiness?.n ?? 0) >= MAX_REQUESTS_PER_BUSINESS_PER_HOUR) throw tooManyRequests(600);

  const source = await resolveSource(business, { code: input.src, utm: input.utm, referrer: input.referrer, userAgent: ctx.userAgent });
  const serviceName = service?.name ?? (input.customService?.trim() || "Something else");
  const answers = service ? describeAnswers(pricedService(service), validated.answers) : [];

  // Outside the transaction: the first hash may read the instance secret from the database.
  const ipHash = await hashIp(ctx.ip);
  const lead = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(schema.leads)
      .values({
        id: newId("led"),
        businessId: business.id,
        publicToken: newToken(24),
        status: "estimating",
        name: input.name,
        email,
        phone,
        postalCode: input.postalCode.slice(0, 5),
        serviceId: service?.id ?? null,
        serviceName,
        answers,
        description: input.description,
        timing: input.timing,
        source,
        consent: true,
        // Store the sentence the server would have shown, never text supplied by the browser.
        consentText: consentText(business),
        ipHash,
        userAgent: ctx.userAgent?.slice(0, 300) ?? null,
      })
      .returning();
    await enqueue("lead.estimate", { leadId: row.id }, { priority: 10, dedupeKey: `estimate:${row.id}`, businessId: business.id }, tx);
    return row;
  });

  if (input.draftKey && input.photoIds.length) {
    await claimDraftPhotos(business.id, lead.id, input.draftKey, input.photoIds).catch((err) => log.warn("could not attach photos", { error: String(err) }));
  }
  // Asking this business for a new estimate is fresh consent: an earlier unsubscribe or "not now"
  // must not swallow the estimate they just requested. Bounces and complaints stay in force.
  await resubscribe(business.id, email);
  await track({
    businessId: business.id,
    type: "lead_created",
    leadId: lead.id,
    visitorId: input.visitorId ?? null,
    linkCode: source.code ?? null,
    meta: { service: service?.key ?? "custom", timing: input.timing, hasPhone: Boolean(phone), photos: input.photoIds.length, platform: source.platform ?? null },
  });
  return { lead };
}
