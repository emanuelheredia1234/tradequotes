import "server-only";
import { and, asc, desc, eq, ilike, inArray, isNull, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { DateTime } from "luxon";
import { z } from "zod";
import {
  ESTIMATE_LIMITS,
  LEADS_PER_PAGE,
  LEAD_TABS,
  LOST_REASONS,
  NOTES_MAX,
  lineCents,
  scaled,
  type ActivityItem,
  type BookingSummaryData,
  type EmailPreview,
  type EstimateInput,
  type FollowUpState,
  type LeadDetail,
  type LeadEstimate,
  type LeadListPage,
  type LeadListRow,
  type LeadPollState,
  type LeadTab,
  type OutcomeInput,
} from "@/lib/dto/leads";
import { formatAddress, formatClock, formatDay, formatMoney, formatRange, telHref, timeAgo } from "@/lib/format";
import { newId } from "@/lib/ids";
import { TIMING_LABELS, sourceLabel, type Tone } from "@/lib/labels";
import type { EstimateLineItem, EventType, LeadStatus } from "@/lib/types";
import { getDb, schema } from "../db/client";
import { badRequest, conflict, notFound, unprocessable } from "../http/errors";
import { enqueue, kickJobs } from "../jobs/queue";
import { workerRunning } from "../jobs/worker";
import { track } from "../analytics/events";
import { appointmentLabel, whenLabel } from "../booking/service";
import { MAX_USEFUL_SPREAD, sumLineItems } from "../estimate/engine";
import { assetPath } from "../media/assets";
import type { Business, Estimate, Lead } from "../db/schema";
import { estimatePath } from "./compose";
import { deliverEstimate, latestEstimate } from "./estimate-job";
import { stopFollowUps } from "./follow-up";
import { listLeadPhotos } from "./photos";
import { currentBooking } from "./view";

/** A reply within this many minutes still counts as fast (speed-to-lead research). */
const QUICK_REPLY_MINUTES = 15;
/** After this long an unopened request is old news; flagging it red would only drown out the fresh ones. */
const OVERDUE_WINDOW_HOURS = 48;
const CLOSED: LeadStatus[] = ["won", "lost", "spam"];
const LEAD_ID = /^led_[A-Za-z0-9]{6,40}$/;
const EMAIL_ID = /^eml_[A-Za-z0-9]{6,40}$/;

// ───────────────────────────── Shared helpers ─────────────────────────────

/** "Tue, Jan 5 at 9:30 am" in the business time zone. */
function atLabel(date: Date, timezone: string): string {
  return `${formatDay(date, timezone)} at ${formatClock(date, timezone)}`;
}

function localDate(date: Date, timezone: string): string {
  return DateTime.fromJSDate(date, { zone: timezone }).toISODate() ?? date.toISOString().slice(0, 10);
}

function mapsUrl(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

const QUEUES = Symbol.for("tradequotes.leadQueues");
const queueHolder = globalThis as typeof globalThis & { [QUEUES]?: Map<string, Promise<void>> };
// On globalThis because each route bundle may load its own copy of this module.
const leadQueues = (queueHolder[QUEUES] ??= new Map<string, Promise<void>>());

/**
 * Runs estimate changes for one request one at a time: saving, sending and
 * recalculating each check the current version and then act on it. Side by
 * side (a double tap, two tabs) a send could mail a version a save had just
 * replaced, or two taps could both record a send. The app is one process, so
 * a queue in memory per request is enough.
 */
async function oneAtATime<T>(leadId: string, work: () => Promise<T>): Promise<T> {
  const previous = leadQueues.get(leadId) ?? Promise.resolve();
  const run = previous.then(work);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  leadQueues.set(leadId, tail);
  try {
    return await run;
  } finally {
    if (leadQueues.get(leadId) === tail) leadQueues.delete(leadId);
  }
}

/** The business's own request. Another business's id answers exactly like one that never existed. */
export async function ownLead(businessId: string, leadId: string): Promise<Lead> {
  if (!LEAD_ID.test(leadId)) throw notFound();
  const db = await getDb();
  const [lead] = await db
    .select()
    .from(schema.leads)
    .where(and(eq(schema.leads.id, leadId), eq(schema.leads.businessId, businessId)));
  if (!lead) throw notFound();
  return lead;
}

/**
 * Records the contractor's first look at (or first action on) a request, once.
 * This is the response-time figure, so only the first call counts.
 */
export async function stampFirstAction(lead: Pick<Lead, "id" | "businessId" | "createdAt">, now = new Date()): Promise<boolean> {
  const db = await getDb();
  const updated = await db
    .update(schema.leads)
    .set({ firstActionAt: now })
    .where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, lead.businessId), isNull(schema.leads.firstActionAt)))
    .returning({ id: schema.leads.id });
  if (updated.length === 0) return false;
  await track({
    businessId: lead.businessId,
    type: "contractor_first_action",
    leadId: lead.id,
    meta: { secondsSinceRequest: Math.max(0, Math.round((now.getTime() - lead.createdAt.getTime()) / 1000)) },
  });
  return true;
}

/** Queued follow-up jobs would only wake the worker to skip themselves; removing them keeps an idle database idle. */
async function dropQueuedFollowUps(businessId: string, leadId: string): Promise<void> {
  const db = await getDb();
  await db
    .delete(schema.jobs)
    .where(
      and(
        eq(schema.jobs.type, "lead.follow_up"),
        eq(schema.jobs.status, "queued"),
        eq(schema.jobs.businessId, businessId),
        sql`${schema.jobs.payload}->>'leadId' = ${leadId}`,
      ),
    );
}

// ───────────────────────────── List ─────────────────────────────

export interface ListParams {
  tab: LeadTab;
  q: string;
  page: number;
  spam: boolean;
}

const TAB_KEYS = LEAD_TABS.map((t) => t.key);

/** Reads ?tab=&q=&page=&spam= leniently: a bad value falls back to the default instead of an error page. */
export function parseListParams(raw: Record<string, string | string[] | undefined>): ListParams {
  const one = (key: string) => {
    const value = raw[key];
    return (Array.isArray(value) ? value[0] : value) ?? "";
  };
  const tab = TAB_KEYS.find((key) => key === one("tab")) ?? "needs_you";
  const page = Number.parseInt(one("page"), 10);
  return {
    tab,
    q: one("q").trim().slice(0, 80),
    page: Number.isFinite(page) && page > 0 ? Math.min(page, 10_000) : 1,
    spam: tab === "all" && one("spam") === "1",
  };
}

const L = schema.leads;

function tabCondition(tab: LeadTab): SQL {
  switch (tab) {
    case "needs_you":
      return or(inArray(L.status, ["new", "needs_review"]), and(isNull(L.firstActionAt), notInArray(L.status, CLOSED)))!;
    case "open":
      return inArray(L.status, ["estimating", "estimate_sent", "viewed"]);
    case "booked":
    case "won":
    case "lost":
      return eq(L.status, tab);
    case "all":
      return ne(L.status, "spam");
  }
}

function searchCondition(q: string): SQL | undefined {
  if (!q) return undefined;
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const parts: SQL[] = [ilike(L.name, like), ilike(L.email, like), ilike(L.serviceName, like)];
  const digits = q.replace(/\D/g, "");
  // Phones are stored as digits only, so "(512) 555" must be compared without its punctuation.
  if (digits.length >= 3) parts.push(ilike(L.phone, `%${digits}%`));
  return or(...parts);
}

interface ListRowRecord {
  id: string;
  name: string;
  serviceName: string;
  status: LeadStatus;
  firstActionAt: Date | null;
  emergency: boolean;
  timing: Lead["timing"];
  source: Lead["source"];
  createdAt: Date;
  wonValueCents: number | null;
  estimateLow: number | null;
  estimateHigh: number | null;
  bookingStart: Date | string | null;
  bookingEnd: Date | string | null;
  bookingTimezone: string | null;
}

const CURRENT_ESTIMATE = `select e.$col from estimates e
  where e.lead_id = "leads"."id" and e.business_id = "leads"."business_id" and e.status <> 'superseded'
  order by e.version desc limit 1`;
const CURRENT_BOOKING = `select b.$col from bookings b
  where b.lead_id = "leads"."id" and b.business_id = "leads"."business_id" and b.status = 'confirmed'
  order by b.created_at desc limit 1`;

/** One page of requests plus the count for every tab, in two queries whatever the page size. */
export async function listLeads(business: Pick<Business, "id" | "timezone">, params: ListParams, now = new Date()): Promise<LeadListPage> {
  const db = await getDb();
  const search = searchCondition(params.q);
  const scope = and(eq(L.businessId, business.id), search);

  const countColumns = Object.fromEntries(TAB_KEYS.map((key) => [key, sql<number>`count(*) filter (where ${tabCondition(key)})::int`])) as Record<LeadTab, SQL<number>>;
  const [countRow] = await db
    .select({ ...countColumns, spam: sql<number>`count(*) filter (where ${eq(L.status, "spam")})::int` })
    .from(L)
    .where(scope);
  const counts = Object.fromEntries(TAB_KEYS.map((key) => [key, Number(countRow?.[key] ?? 0)])) as Record<LeadTab, number>;
  const spamCount = Number(countRow?.spam ?? 0);

  const total = params.spam ? spamCount : counts[params.tab];
  const pageCount = Math.max(1, Math.ceil(total / LEADS_PER_PAGE));
  const page = Math.min(params.page, pageCount);

  const records: ListRowRecord[] = total
    ? await db
        .select({
          id: L.id,
          name: L.name,
          serviceName: L.serviceName,
          status: L.status,
          firstActionAt: L.firstActionAt,
          emergency: L.emergency,
          timing: L.timing,
          source: L.source,
          createdAt: L.createdAt,
          wonValueCents: L.wonValueCents,
          // Correlated subqueries keep this a single statement for the whole page. Written with explicit
          // aliases because Drizzle leaves column names unqualified in a single-table select.
          estimateLow: sql<number | null>`(${sql.raw(CURRENT_ESTIMATE.replace("$col", "total_low_cents"))})`,
          estimateHigh: sql<number | null>`(${sql.raw(CURRENT_ESTIMATE.replace("$col", "total_high_cents"))})`,
          bookingStart: sql<Date | string | null>`(${sql.raw(CURRENT_BOOKING.replace("$col", "starts_at"))})`,
          bookingEnd: sql<Date | string | null>`(${sql.raw(CURRENT_BOOKING.replace("$col", "ends_at"))})`,
          bookingTimezone: sql<string | null>`(${sql.raw(CURRENT_BOOKING.replace("$col", "timezone"))})`,
        })
        .from(L)
        .where(and(scope, params.spam ? eq(L.status, "spam") : tabCondition(params.tab)))
        .orderBy(desc(L.createdAt), desc(L.id))
        .limit(LEADS_PER_PAGE)
        .offset((page - 1) * LEADS_PER_PAGE)
    : [];

  const rows: LeadListRow[] = records.map((r) => {
    const unopened = r.firstActionAt === null && !CLOSED.includes(r.status);
    const age = now.getTime() - r.createdAt.getTime();
    const high = Number(r.estimateHigh ?? 0);
    const range = high > 0 ? { lowCents: Number(r.estimateLow ?? 0), highCents: high } : null;
    return {
      id: r.id,
      name: r.name,
      serviceName: r.serviceName,
      status: r.status,
      unopened,
      emergency: r.emergency,
      timing: r.timing,
      sourceLabel: sourceLabel(r.source.platform),
      createdAt: r.createdAt.toISOString(),
      ago: timeAgo(r.createdAt, now),
      overdue: unopened && age > QUICK_REPLY_MINUTES * 60_000 && age < OVERDUE_WINDOW_HOURS * 3_600_000,
      range,
      bookedLabel:
        r.bookingStart && r.bookingEnd
          ? whenLabel({ startsAt: new Date(r.bookingStart), endsAt: new Date(r.bookingEnd), timezone: r.bookingTimezone || business.timezone })
          : null,
      wonValueCents: r.wonValueCents,
    };
  });

  return { tab: params.tab, q: params.q, spam: params.spam, page, pageCount, total, counts, spamCount, rows };
}

// ───────────────────────────── Request detail ─────────────────────────────

const STOP_REASONS: Record<string, string> = {
  booked: "The customer booked a visit.",
  won: "You marked the request as won.",
  lost: "You marked the request as lost.",
  spam: "You marked it as not a real request.",
  stopped: "You stopped them.",
  unsubscribed: "The customer unsubscribed.",
  not_now: "The customer said not now.",
  bounce: "Email to this address bounced.",
  complaint: "The customer reported the email as spam.",
};

const EMAIL_KINDS: Record<string, string> = {
  estimate_ready: "Estimate emailed to the customer",
  request_received: "Request confirmation to the customer",
  follow_up: "Follow-up email to the customer",
  booking_confirmed: "Booking confirmation to the customer",
  booking_canceled: "Cancellation notice to the customer",
  booking_reminder: "Appointment reminder to the customer",
  contractor_new_lead: "New request alert to you",
  contractor_booking: "Booking alert to you",
  contractor_reminder: "Appointment reminder to you",
};

const ACTIVITY_EVENTS: Partial<Record<EventType, string>> = {
  lead_created: "Request received",
  estimate_shown: "Customer saw the estimate right after asking",
  estimate_sent: "Estimate sent to the customer",
  estimate_viewed: "Customer opened the estimate",
  email_click: "Customer clicked a link in an email",
  contractor_first_action: "You opened the request",
  booking_created: "Visit booked",
  booking_rescheduled: "Visit moved to another time",
  booking_canceled: "Visit canceled",
  unsubscribed: "Customer unsubscribed from emails",
  job_won: "Marked as won",
  job_lost: "Marked as lost",
};

/** Why the follow-ups ended, still true after the request was reopened. */
function stopReason(lead: Pick<Lead, "status" | "followUpStopReason">): string {
  const reason = lead.followUpStopReason ?? "";
  const outcome = reason === "won" || reason === "lost" || reason === "spam";
  if (outcome && lead.status !== reason) return `They ended when ${STOP_REASONS[reason].charAt(0).toLowerCase()}${STOP_REASONS[reason].slice(1, -1)}, and do not restart after reopening.`;
  return STOP_REASONS[reason] ?? "They were stopped.";
}

function emailStatus(email: { status: string; provider: string | null; error: string | null }): { label: string; tone: Tone; note: string | null } {
  if (email.status === "sent" && email.provider === "log") {
    return { label: "Saved, not sent", tone: "neutral", note: "Email delivery is not set up yet, so this email was saved here instead of being sent." };
  }
  switch (email.status) {
    case "sent":
      return { label: "Sent", tone: "ok", note: null };
    case "queued":
      return { label: "Sending", tone: "info", note: null };
    case "skipped":
      return { label: "Not sent", tone: "warn", note: email.error };
    default:
      return { label: "Failed", tone: "danger", note: "The email service could not deliver it after several tries." };
  }
}

function eventDetail(type: EventType, meta: Record<string, unknown>): string | null {
  if (type === "job_won" && typeof meta.valueCents === "number") return `Job value ${formatMoney(meta.valueCents)}`;
  if (type === "job_lost" && typeof meta.reason === "string") return meta.reason;
  if (type === "booking_canceled") return meta.by === "business" ? "Canceled by you" : meta.by === "customer" ? "Canceled by the customer" : null;
  return null;
}

async function activityFor(business: Business, lead: Lead, estimates: Pick<Estimate, "id" | "version" | "source" | "totalLowCents" | "totalHighCents" | "createdAt">[]): Promise<ActivityItem[]> {
  const db = await getDb();
  const tz = business.timezone;
  const [events, emails] = await Promise.all([
    db
      .select({ id: schema.events.id, type: schema.events.type, meta: schema.events.meta, createdAt: schema.events.createdAt })
      .from(schema.events)
      .where(and(eq(schema.events.businessId, business.id), eq(schema.events.leadId, lead.id), inArray(schema.events.type, Object.keys(ACTIVITY_EVENTS) as EventType[])))
      .orderBy(desc(schema.events.createdAt))
      .limit(100),
    db
      .select({
        id: schema.emails.id,
        kind: schema.emails.kind,
        subject: schema.emails.subject,
        toEmail: schema.emails.toEmail,
        status: schema.emails.status,
        provider: schema.emails.provider,
        error: schema.emails.error,
        createdAt: schema.emails.createdAt,
      })
      .from(schema.emails)
      .where(and(eq(schema.emails.businessId, business.id), eq(schema.emails.leadId, lead.id)))
      .orderBy(desc(schema.emails.createdAt))
      .limit(100),
  ]);

  const items: ActivityItem[] = [
    ...events.map((e) => ({
      key: `evt-${e.id}`,
      at: e.createdAt.toISOString(),
      atLabel: atLabel(e.createdAt, tz),
      title: ACTIVITY_EVENTS[e.type] ?? e.type,
      detail: e.type === "lead_created" ? `From ${sourceLabel(lead.source.platform)}` : eventDetail(e.type, e.meta),
      email: null,
    })),
    ...emails.map((m) => {
      const status = emailStatus(m);
      return {
        key: `eml-${m.id}`,
        at: m.createdAt.toISOString(),
        atLabel: atLabel(m.createdAt, tz),
        title: EMAIL_KINDS[m.kind] ?? "Email",
        detail: null,
        email: { id: m.id, subject: m.subject, to: m.toEmail, statusLabel: status.label, statusTone: status.tone, note: status.note },
      };
    }),
    ...estimates.map((e) => ({
      key: `est-${e.id}`,
      at: e.createdAt.toISOString(),
      atLabel: atLabel(e.createdAt, tz),
      title: e.source === "manual" ? `You saved estimate version ${e.version}` : e.version > 1 ? `Estimate recalculated (version ${e.version})` : "Estimate prepared from your price book",
      detail: e.totalHighCents > 0 ? formatRange(e.totalLowCents, e.totalHighCents) : "No price yet",
      email: null,
    })),
  ];
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

async function followUpState(business: Business, lead: Lead): Promise<FollowUpState> {
  if (lead.followUpStoppedAt) return { next: null, queued: 0, stoppedReason: stopReason(lead) };
  const db = await getDb();
  const queued = await db
    .select({ runAt: schema.jobs.runAt, payload: schema.jobs.payload })
    .from(schema.jobs)
    .where(
      and(
        eq(schema.jobs.type, "lead.follow_up"),
        eq(schema.jobs.status, "queued"),
        eq(schema.jobs.businessId, business.id),
        sql`${schema.jobs.payload}->>'leadId' = ${lead.id}`,
      ),
    )
    .orderBy(asc(schema.jobs.runAt))
    .limit(10);
  const first = queued[0];
  if (!first) return { next: null, queued: 0, stoppedReason: null };
  const step = first.payload.step;
  return {
    next: { atLabel: atLabel(first.runAt, business.timezone), stepLabel: step === "expiry" ? "Reminder before the estimate expires" : `Follow-up ${String(step)}` },
    queued: queued.length,
    stoppedReason: null,
  };
}

function estimateDto(business: Business, estimate: Estimate): LeadEstimate {
  const tz = business.timezone;
  const spread = estimate.totalLowCents > 0 ? estimate.totalHighCents / estimate.totalLowCents : Infinity;
  return {
    id: estimate.id,
    version: estimate.version,
    status: estimate.status,
    source: estimate.source,
    lowCents: estimate.totalLowCents,
    highCents: estimate.totalHighCents,
    ballpark: estimate.totalHighCents > 0 && (estimate.confidence === "low" || spread > MAX_USEFUL_SPREAD),
    lineItems: estimate.lineItems.map((i) => ({
      id: i.id,
      name: i.name,
      description: i.description,
      quantity: i.quantity,
      unitLabel: i.unitLabel,
      unitLowCents: i.unitLowCents,
      unitHighCents: i.unitHighCents,
      totalLowCents: i.totalLowCents,
      totalHighCents: i.totalHighCents,
      basis: i.basis,
    })),
    tiers: estimate.tiers,
    summary: estimate.summary,
    included: estimate.included,
    canChange: estimate.exclusions,
    assumptions: estimate.assumptions,
    timeline: estimate.timeline,
    validUntil: estimate.validUntil ? localDate(estimate.validUntil, tz) : null,
    validUntilLabel: estimate.validUntil ? formatDay(estimate.validUntil, tz, { year: true }) : null,
    reviewReasons: estimate.flags.reviewReasons,
    sentLabel: estimate.sentAt ? atLabel(estimate.sentAt, tz) : null,
    firstViewedLabel: estimate.firstViewedAt ? atLabel(estimate.firstViewedAt, tz) : null,
    viewCount: estimate.viewCount,
  };
}

function sourceDetail(source: Lead["source"]): string | null {
  const parts: string[] = [];
  if (source.confidence === "exact") parts.push("Came through the link on one of your posts");
  else if (source.confidence === "modeled") parts.push("Came through your profile link, matched to your latest post");
  if (source.embedded) parts.push("Sent from the form on your website");
  if (source.utmCampaign) parts.push(`Campaign: ${source.utmCampaign}`);
  return parts.length ? parts.join(". ") + "." : null;
}

/** Everything the request page shows, or null for a request that is not this business's. */
export async function leadDetail(business: Business, leadId: string, now = new Date()): Promise<LeadDetail | null> {
  if (!LEAD_ID.test(leadId)) return null;
  const db = await getDb();
  const [lead] = await db
    .select()
    .from(schema.leads)
    .where(and(eq(schema.leads.id, leadId), eq(schema.leads.businessId, business.id)));
  if (!lead) return null;
  const tz = business.timezone;

  const [estimates, booking, photos] = await Promise.all([
    db
      .select()
      .from(schema.estimates)
      .where(and(eq(schema.estimates.leadId, lead.id), eq(schema.estimates.businessId, business.id)))
      .orderBy(desc(schema.estimates.version)),
    currentBooking(lead.id),
    listLeadPhotos(lead),
  ]);
  const current = estimates.find((e) => e.status !== "superseded") ?? null;
  const [activity, followUps] = await Promise.all([activityFor(business, lead, estimates), followUpState(business, lead)]);

  // A booking stores the whole street address in addressLine, ZIP included; adding the parts again would repeat them.
  const address = lead.addressLine && (!lead.postalCode || lead.addressLine.includes(lead.postalCode)) ? lead.addressLine : formatAddress(lead);
  const bookingData: BookingSummaryData | null =
    booking && booking.businessId === business.id
      ? {
          kindLabel: appointmentLabel(booking.kind, business.profile.freeEstimates),
          whenLabel: whenLabel(booking),
          address: booking.address,
          mapsUrl: booking.address ? mapsUrl(booking.address) : null,
          phone: booking.phone ?? lead.phone,
          phoneHref: telHref(booking.phone ?? lead.phone),
          note: booking.customerNote,
        }
      : null;

  const today = DateTime.fromJSDate(now, { zone: tz });
  return {
    id: lead.id,
    name: lead.name,
    email: lead.email,
    phone: lead.phone,
    phoneHref: telHref(lead.phone),
    status: lead.status,
    emergency: current?.flags.emergency ?? lead.emergency,
    serviceName: lead.serviceName,
    answers: lead.answers.map((a) => ({ label: a.label, display: a.display })),
    description: lead.description,
    timingLabel: TIMING_LABELS[lead.timing],
    postalCode: lead.postalCode,
    address: address || null,
    mapsUrl: address ? mapsUrl(address) : null,
    sourceLabel: sourceLabel(lead.source.platform),
    sourceDetail: sourceDetail(lead.source),
    receivedLabel: atLabel(lead.createdAt, tz),
    receivedAgo: timeAgo(lead.createdAt, now),
    photos: photos.map((p) => ({ id: p.id, url: assetPath(p), thumbUrl: assetPath(p, "thumb") })),
    estimatePath: estimatePath(lead),
    estimate: current ? estimateDto(business, current) : null,
    estimating: lead.status === "estimating",
    estimateMode: business.settings.estimate.mode,
    booking: bookingData,
    wonValueCents: lead.wonValueCents,
    lostReason: lead.lostReason,
    notes: lead.notes,
    followUps,
    activity,
    today: today.toISODate() ?? "",
    defaultValidUntil: today.plus({ days: business.settings.estimate.validDays }).toISODate() ?? "",
  };
}

/** The request page: the first visit counts as the contractor's first response, then the page shows that too. */
export async function openLead(business: Business, leadId: string, now = new Date()): Promise<LeadDetail | null> {
  if (!LEAD_ID.test(leadId)) return null;
  const db = await getDb();
  const [lead] = await db
    .select({ id: schema.leads.id, businessId: schema.leads.businessId, createdAt: schema.leads.createdAt })
    .from(schema.leads)
    .where(and(eq(schema.leads.id, leadId), eq(schema.leads.businessId, business.id)));
  if (!lead) return null;
  await stampFirstAction(lead, now);
  return leadDetail(business, leadId, now);
}

export async function leadPollState(businessId: string, leadId: string): Promise<LeadPollState> {
  const lead = await ownLead(businessId, leadId);
  const estimate = lead.status === "estimating" ? null : await latestEstimate(lead.id);
  return { status: lead.status, estimating: lead.status === "estimating", estimateVersion: estimate?.version ?? null };
}

// ───────────────────────────── Notes and outcome ─────────────────────────────

const outcomeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("won"),
    valueDollars: z
      .number({ error: "Enter the job value in dollars." })
      // Checked in cents: $0.001 is above zero but would be stored as nothing.
      .refine((v) => scaled(v, 2) >= 1, { error: "Enter a job value above zero." })
      .refine((v) => scaled(v, 2) <= ESTIMATE_LIMITS.totalCents, { error: "That value is too large." }),
  }),
  z.strictObject({
    kind: z.literal("lost"),
    reason: z.enum(LOST_REASONS, { error: "Pick a reason." }),
    note: z.string().trim().max(500, { error: "Keep the note under 500 characters." }).optional(),
  }),
  z.strictObject({ kind: z.literal("spam") }),
  z.strictObject({ kind: z.literal("reopen") }),
]) satisfies z.ZodType<OutcomeInput, unknown>;

export const leadPatchSchema = z
  .strictObject({
    notes: z.string().max(NOTES_MAX, { error: `Keep notes under ${NOTES_MAX.toLocaleString("en-US")} characters.` }).optional(),
    outcome: outcomeSchema.optional(),
  })
  .refine((v) => v.notes !== undefined || v.outcome !== undefined, { error: "Nothing to change." });

export type LeadPatch = z.infer<typeof leadPatchSchema>;

/** Where a reopened request belongs, judged from what actually happened to it. */
async function reopenedStatus(lead: Lead): Promise<LeadStatus> {
  if (await currentBooking(lead.id)) return "booked";
  const estimate = await latestEstimate(lead.id);
  if (estimate?.status === "sent") return estimate.firstViewedAt ? "viewed" : "estimate_sent";
  return "needs_review";
}

async function applyOutcome(lead: Lead, outcome: OutcomeInput): Promise<LeadStatus> {
  const db = await getDb();
  const now = new Date();
  const closed = CLOSED.includes(lead.status);

  if (outcome.kind === "reopen") {
    if (!closed) throw conflict("This request is already open.");
    const status = await reopenedStatus(lead);
    await db.update(schema.leads).set({ status, wonValueCents: null, lostReason: null, updatedAt: now }).where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, lead.businessId)));
    return status;
  }
  // Switching straight from one outcome to another (won to spam) is almost always a mis-tap; reopening first makes it deliberate.
  if (closed && lead.status !== outcome.kind) throw conflict("Reopen this request before changing how it ended.");

  if (outcome.kind === "won") {
    const valueCents = scaled(outcome.valueDollars, 2);
    await db.update(schema.leads).set({ status: "won", wonValueCents: valueCents, lostReason: null, updatedAt: now }).where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, lead.businessId)));
    await track({ businessId: lead.businessId, type: "job_won", leadId: lead.id, meta: { valueCents } });
  } else if (outcome.kind === "lost") {
    const reason = outcome.note ? `${outcome.reason}: ${outcome.note}` : outcome.reason;
    await db.update(schema.leads).set({ status: "lost", lostReason: reason, wonValueCents: null, updatedAt: now }).where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, lead.businessId)));
    await track({ businessId: lead.businessId, type: "job_lost", leadId: lead.id, meta: { reason: outcome.reason } });
  } else {
    await db.update(schema.leads).set({ status: "spam", updatedAt: now }).where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, lead.businessId)));
  }
  await stopFollowUps(lead.id, outcome.kind);
  await dropQueuedFollowUps(lead.businessId, lead.id);
  return outcome.kind;
}

/** Saves notes and/or an outcome change. Returns the request's status afterwards. */
export async function updateLead(businessId: string, leadId: string, patch: LeadPatch): Promise<{ status: LeadStatus }> {
  const lead = await ownLead(businessId, leadId);
  if (patch.notes !== undefined) {
    const db = await getDb();
    await db.update(schema.leads).set({ notes: patch.notes, updatedAt: new Date() }).where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, lead.businessId)));
  }
  let status = lead.status;
  if (patch.outcome) {
    status = await applyOutcome(lead, patch.outcome);
    await stampFirstAction(lead);
  }
  return { status };
}

// ───────────────────────────── Estimate editing ─────────────────────────────

const LIMITS = ESTIMATE_LIMITS;
const text = (max: number, what: string) => z.string().trim().max(max, { error: `Keep ${what} under ${max} characters.` });
const dollars = z
  .number({ error: "Enter an amount in dollars." })
  .min(0, { error: "Amounts cannot be negative." })
  .max(LIMITS.unitDollars, { error: "That amount is too large." });
// Errors are reported on the list itself: the editor shows each list as one box, not one field per line.
const list = (what: string) =>
  z
    .array(z.string({ error: "Write one item per line." }).trim())
    .max(LIMITS.listItems, { error: `List at most ${LIMITS.listItems} ${what}.` })
    .refine((items) => items.every((item) => item.length <= LIMITS.listItem), { error: `Keep each line under ${LIMITS.listItem} characters.` })
    .transform((items) => items.filter(Boolean));

const lineSchema = z
  .strictObject({
    id: z.string().max(40).optional(),
    name: z.string().trim().min(1, { error: "Give this item a name." }).max(LIMITS.name, { error: `Keep the name under ${LIMITS.name} characters.` }),
    description: text(LIMITS.description, "the description").default(""),
    quantity: z
      .number({ error: "Enter a quantity." })
      // Checked at the precision that is stored: 0.0001 is above zero but would be saved as 0.
      .refine((q) => scaled(q, 3) > 0, { error: "The quantity must be above zero." })
      .refine((q) => q <= LIMITS.quantity, { error: "That quantity is too large." }),
    unitLabel: text(LIMITS.unitLabel, "the unit").default(""),
    unitLowDollars: dollars,
    unitHighDollars: dollars,
  })
  .refine((l) => scaled(l.unitLowDollars, 2) <= scaled(l.unitHighDollars, 2), { error: "The high price must be at least the low price.", path: ["unitHighDollars"] });

export const estimateInputSchema = z.strictObject({
  lineItems: z
    .array(lineSchema)
    .min(1, { error: "Add at least one line item." })
    .max(LIMITS.lineItems, { error: `An estimate can have at most ${LIMITS.lineItems} line items.` }),
  summary: text(LIMITS.summary, "the summary").default(""),
  included: list("included items").default([]),
  canChange: list("things that can change the price").default([]),
  assumptions: list("assumptions").default([]),
  timeline: text(LIMITS.timeline, "the timeline").default(""),
  validUntil: z.iso.date({ error: "Pick the date the estimate is valid until." }),
}) satisfies z.ZodType<EstimateInput, unknown>;

function sameLine(a: Pick<EstimateLineItem, "name" | "quantity" | "unitLowCents" | "unitHighCents">, b: Pick<EstimateLineItem, "name" | "quantity" | "unitLowCents" | "unitHighCents">): boolean {
  return a.name === b.name && a.quantity === b.quantity && a.unitLowCents === b.unitLowCents && a.unitHighCents === b.unitHighCents;
}

/**
 * Saves the contractor's edit as a new estimate version waiting for review.
 * Every figure is recomputed here from the line items; nothing the browser
 * says about totals is trusted.
 */
export async function saveEstimateVersion(business: Business, leadId: string, input: EstimateInput): Promise<{ estimateId: string; version: number; lowCents: number; highCents: number }> {
  const lead = await ownLead(business.id, leadId);
  return oneAtATime(lead.id, () => saveVersion(business, lead.id, input));
}

async function saveVersion(business: Business, leadId: string, input: EstimateInput): Promise<{ estimateId: string; version: number; lowCents: number; highCents: number }> {
  const lead = await ownLead(business.id, leadId);
  if (lead.status === "estimating") throw conflict("A new estimate is being prepared right now. Wait until it is ready, then edit it.");
  if (lead.status === "spam") throw conflict("Reopen this request before editing its estimate.");

  const tz = business.timezone;
  const today = DateTime.now().setZone(tz).startOf("day");
  const valid = DateTime.fromISO(input.validUntil, { zone: tz });
  if (!valid.isValid || valid < today) throw badRequest("Please check the highlighted fields.", { validUntil: "Pick today or a later date." });
  if (valid > today.plus({ days: LIMITS.validDaysMax })) throw badRequest("Please check the highlighted fields.", { validUntil: "Pick a date within a year from today." });

  const previous = await latestEstimate(lead.id);
  const previousById = new Map((previous?.lineItems ?? []).map((item) => [item.id, item]));
  const lineItems: EstimateLineItem[] = input.lineItems.map((line) => {
    const cents = lineCents(line);
    const old = line.id ? previousById.get(line.id) : undefined;
    const draft = { name: line.name, quantity: cents.quantity, unitLowCents: cents.unitLowCents, unitHighCents: cents.unitHighCents };
    // A price-book line keeps that label only while its figures are the price book's.
    const untouched = old !== undefined && sameLine(old, draft);
    return {
      id: old?.id ?? newId("itm"),
      name: line.name,
      description: line.description,
      quantity: cents.quantity,
      unitLabel: line.unitLabel,
      unitLowCents: cents.unitLowCents,
      unitHighCents: cents.unitHighCents,
      totalLowCents: cents.totalLowCents,
      totalHighCents: cents.totalHighCents,
      basis: untouched ? old.basis : "custom",
      serviceKey: untouched ? old.serviceKey : null,
    };
  });
  const rounded = sumLineItems(lineItems);
  const exactLow = lineItems.reduce((sum, item) => sum + item.totalLowCents, 0);
  // Rounding gives very small totals a $25 floor; the customer must never see a low figure above the contractor's own.
  const totals = { totalLowCents: Math.min(rounded.totalLowCents, exactLow), totalHighCents: rounded.totalHighCents };
  if (totals.totalHighCents > LIMITS.totalCents || lineItems.some((i) => i.totalHighCents > LIMITS.totalCents)) {
    throw badRequest("This estimate adds up to more than the app can store. Check the quantities and prices.");
  }
  const linesChanged = !previous || previous.lineItems.length !== lineItems.length || lineItems.some((item, i) => !sameLine(item, previous.lineItems[i]));

  const db = await getDb();
  const saved = await db.transaction(async (tx) => {
    // Lock the request so two saves at once cannot both become the same version.
    const [locked] = await tx.select({ status: schema.leads.status }).from(schema.leads).where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, lead.businessId))).for("update");
    if (locked?.status === "estimating") throw conflict("A new estimate is being prepared right now. Wait until it is ready, then edit it.");
    const [last] = await tx
      .select({ version: schema.estimates.version })
      .from(schema.estimates)
      .where(and(eq(schema.estimates.leadId, lead.id), eq(schema.estimates.businessId, lead.businessId)))
      .orderBy(desc(schema.estimates.version))
      .limit(1);
    const now = new Date();
    await tx
      .update(schema.estimates)
      .set({ status: "superseded", updatedAt: now })
      .where(and(eq(schema.estimates.leadId, lead.id), eq(schema.estimates.businessId, lead.businessId), ne(schema.estimates.status, "superseded")));
    const [estimate] = await tx
      .insert(schema.estimates)
      .values({
        id: newId("est"),
        businessId: business.id,
        leadId: lead.id,
        version: (last?.version ?? 0) + 1,
        status: "pending_review",
        lineItems,
        totalLowCents: totals.totalLowCents,
        totalHighCents: totals.totalHighCents,
        summary: input.summary,
        assumptions: input.assumptions,
        included: input.included,
        exclusions: input.canChange,
        // Options were priced from the old lines; after a change they would contradict the new total.
        tiers: linesChanged ? [] : (previous?.tiers ?? []),
        timeline: input.timeline,
        validUntil: valid.endOf("day").toJSDate(),
        confidence: "high",
        flags: { emergency: previous?.flags.emergency ?? lead.emergency, reviewReasons: [] },
        source: "manual",
        aiMeta: null,
      })
      .returning();
    // The customer's page now shows "being prepared" until this version is sent, so the request needs the contractor again.
    if (locked && ["new", "estimate_sent", "viewed"].includes(locked.status)) {
      await tx.update(schema.leads).set({ status: "needs_review", updatedAt: now }).where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, lead.businessId)));
    }
    return estimate;
  });
  // Reminders about the replaced version must not go out, and their dedupe keys would stop the new version's own from being queued.
  await dropQueuedFollowUps(business.id, lead.id);
  await stampFirstAction(lead);
  return { estimateId: saved.id, version: saved.version, lowCents: saved.totalLowCents, highCents: saved.totalHighCents };
}

/** Emails the current estimate. Clicking twice sends one email: the second call finds it already sent. */
export async function sendLeadEstimate(businessId: string, leadId: string): Promise<{ alreadySent: boolean; status: LeadStatus }> {
  const { id } = await ownLead(businessId, leadId);
  return oneAtATime(id, () => sendCurrent(businessId, id));
}

async function sendCurrent(businessId: string, leadId: string): Promise<{ alreadySent: boolean; status: LeadStatus }> {
  const lead = await ownLead(businessId, leadId);
  if (lead.status === "spam") throw conflict("Reopen this request before sending an estimate.");
  if (lead.status === "estimating") throw conflict("A new estimate is being prepared. Wait until it is ready, then send it.");
  const estimate = await latestEstimate(lead.id);
  if (!estimate) throw conflict("There is no estimate to send yet. Use Edit to write one.");
  if (estimate.status === "sent") return { alreadySent: true, status: lead.status };
  if (estimate.totalHighCents <= 0) throw unprocessable("This estimate has no price yet. Add your prices with Edit, then send it.");
  await deliverEstimate(estimate.id);
  const db = await getDb();
  const [delivered] = await db.select({ status: schema.estimates.status }).from(schema.estimates).where(and(eq(schema.estimates.id, estimate.id), eq(schema.estimates.businessId, businessId)));
  // deliverEstimate returns quietly when the version was replaced in the meantime; saying "sent" then would be untrue.
  if (delivered?.status !== "sent") throw conflict("The estimate changed while it was being sent. Check the new version, then send it.");
  await stampFirstAction(lead);
  const after = await ownLead(businessId, leadId);
  // Follow-ups were queued for the sent version; on a booked or closed request each would only wake the worker to skip itself.
  if (after.followUpStoppedAt) await dropQueuedFollowUps(businessId, lead.id);
  return { alreadySent: false, status: after.status };
}

/** Puts the request back through the automatic estimate. The page polls until it is done. */
export async function recalculateEstimate(businessId: string, leadId: string): Promise<LeadPollState> {
  const { id } = await ownLead(businessId, leadId);
  return oneAtATime(id, () => recalculate(businessId, id));
}

async function recalculate(businessId: string, leadId: string): Promise<LeadPollState> {
  const lead = await ownLead(businessId, leadId);
  if (lead.status === "booked") throw conflict("The customer has already booked a visit. Change the estimate with Edit instead.");
  if (CLOSED.includes(lead.status)) throw conflict("Reopen this request before recalculating its estimate.");
  if (lead.status !== "estimating") {
    const db = await getDb();
    await db.transaction(async (tx) => {
      await tx.update(schema.leads).set({ status: "estimating", updatedAt: new Date() }).where(and(eq(schema.leads.id, lead.id), eq(schema.leads.businessId, lead.businessId)));
      await enqueue("lead.estimate", { leadId: lead.id }, { priority: 10, dedupeKey: `estimate:${lead.id}`, businessId }, tx);
    });
    await dropQueuedFollowUps(businessId, lead.id);
    // Without an always-on worker (serverless hosting) nothing else would pick the job up.
    if (!workerRunning()) kickJobs(["lead.estimate", "email.send"]);
    await stampFirstAction(lead);
  }
  return leadPollState(businessId, leadId);
}

export async function stopLeadFollowUps(businessId: string, leadId: string): Promise<FollowUpState> {
  const lead = await ownLead(businessId, leadId);
  await stopFollowUps(lead.id, "stopped");
  await dropQueuedFollowUps(businessId, lead.id);
  await stampFirstAction(lead);
  const after = await ownLead(businessId, leadId);
  return { next: null, queued: 0, stoppedReason: stopReason(after) };
}

/** A stored email about one of the business's requests, for the in-app preview. */
export async function emailPreview(businessId: string, leadId: string, emailId: string): Promise<EmailPreview> {
  const lead = await ownLead(businessId, leadId);
  if (!EMAIL_ID.test(emailId)) throw notFound();
  const db = await getDb();
  const [email] = await db
    .select({ id: schema.emails.id, subject: schema.emails.subject, to: schema.emails.toEmail, html: schema.emails.html })
    .from(schema.emails)
    .where(and(eq(schema.emails.id, emailId), eq(schema.emails.leadId, lead.id), eq(schema.emails.businessId, businessId)));
  if (!email) throw notFound();
  return email;
}
