import "server-only";
import { and, eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { getDb, schema, type DbOrTx } from "../db/client";
import type { Email } from "../db/schema";
import { emailConfig } from "../env";
import { enqueue } from "../jobs/queue";
import { errorMessage, logger } from "../log";
import { emailDriver } from "./drivers";
import { isRecipientRejection, type EmailMessage } from "./drivers/types";
import { isWebUrl, oneLine } from "./html";
import type { EmailKind, OutgoingEmail } from "./types";
import { suppress, suppressionFor, type SuppressionReason } from "./unsubscribe";

const log = logger("email");

/** The queue takes the attempt limit from the enqueue call, not from the handler definition, so it is stated here: five tries over about twenty minutes. */
const MAX_ATTEMPTS = 5;
/** Email is user-facing work: a customer is waiting for the estimate they just asked for. */
const JOB_PRIORITY = 20;

/**
 * Kinds an opt-out applies to. Booking confirmations, reminders, account mail
 * and contractor alerts are transactional and always go out.
 */
const OPT_OUT_KINDS: ReadonlySet<string> = new Set<EmailKind>(["estimate_ready", "request_received", "follow_up"]);

const SUPPRESSION_NOTES: Record<SuppressionReason, string> = {
  unsubscribed: "Not sent: the recipient unsubscribed.",
  not_now: 'Not sent: the recipient chose "not now".',
  bounce: "Not sent: earlier email to this address bounced.",
  complaint: "Not sent: the recipient reported earlier email as spam.",
};

/**
 * From header: the configured sending address under the given display name,
 * so customers see the contractor's name while the address stays on the
 * platform's authenticated domain. The name is quoted when it contains
 * characters that have a meaning in address headers ("Smith, Jones & Co.").
 */
export function fromHeader(fromName: string, configuredFrom: string): string {
  const address = (/<([^<>]+)>\s*$/.exec(configuredFrom)?.[1] ?? configuredFrom).trim();
  const name = oneLine(fromName).replace(/["\\<>]/g, "").trim();
  if (!name) return address;
  return /[()[\]:;@,.]/.test(name) ? `"${name}" <${address}>` : `${name} <${address}>`;
}

/**
 * Headers the message itself is built from. Setting one through `headers`
 * would add a recipient, change the visible sender or break the MIME
 * structure behind the stored fields' back.
 */
const RESERVED_HEADERS = new Set(
  ["from", "sender", "to", "cc", "bcc", "reply-to", "subject", "date", "message-id", "return-path", "mime-version", "content-type", "content-transfer-encoding", "dkim-signature"],
);

/** Header values are folded to one line; a name that is not a plain token, or that the message owns, is a bug at the call site. */
function cleanHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => {
      if (!/^[A-Za-z0-9-]+$/.test(name)) throw new Error(`Invalid email header name "${name}"`);
      if (RESERVED_HEADERS.has(name.toLowerCase())) throw new Error(`The ${name} header cannot be set through extra headers`);
      return [name, oneLine(value)];
    }),
  );
}

/**
 * One bare address, nothing else. Recipients and reply addresses come from
 * form input; a value like "a@x.com, b@y.com" or "Name <a@x.com>" would send
 * the customer's estimate (or route their reply) somewhere else, so anything
 * that is not a single plain address is refused.
 */
function singleAddress(value: string, field: string): string {
  const address = value.trim();
  if (!/^[^\s@,;:<>()[\]"\\]+@[^\s@,;:<>()[\]"\\]+$/.test(address)) throw new Error(`The ${field} of an email must be a single address`);
  return address;
}

/**
 * An opt-out email must reach Gmail and Yahoo with a one-click unsubscribe
 * (RFC 8058) and must name the business whose opt-outs apply to it; without a
 * business id only platform-wide blocks would be checked and a customer's own
 * unsubscribe would be ignored. Missing either is a bug at the call site.
 */
function assertOptOutReady(email: OutgoingEmail, headers: Record<string, string>): void {
  if (!OPT_OUT_KINDS.has(email.kind)) return;
  if (!email.businessId) throw new Error(`A ${email.kind} email needs the business id its opt-outs are recorded under`);
  const target = /^<([^<>]+)>$/.exec(headers["List-Unsubscribe"] ?? "")?.[1];
  if (!target || !isWebUrl(target) || headers["List-Unsubscribe-Post"] !== "List-Unsubscribe=One-Click") {
    throw new Error(`A ${email.kind} email needs List-Unsubscribe and List-Unsubscribe-Post headers with a web link`);
  }
}

/**
 * Stores an email and queues its delivery. Returns the email id, or null when
 * an email with the same dedupe key already exists, in which case nothing is
 * stored or sent. Pass `tx` to make the email part of the caller's transaction.
 */
export async function queueEmail(email: OutgoingEmail, tx?: DbOrTx): Promise<string | null> {
  const headers = cleanHeaders(email.headers ?? {});
  assertOptOutReady(email, headers);
  const to = singleAddress(email.to, "recipient");
  const replyTo = email.replyTo?.trim() ? singleAddress(email.replyTo, "reply address") : null;
  const db = tx ?? (await getDb());
  const id = newId("eml");
  const inserted = await db
    .insert(schema.emails)
    .values({
      id,
      businessId: email.businessId ?? null,
      leadId: email.leadId ?? null,
      kind: email.kind,
      toEmail: to,
      fromEmail: fromHeader(email.fromName, emailConfig().from),
      replyTo,
      subject: oneLine(email.rendered.subject),
      html: email.rendered.html,
      text: email.rendered.text,
      attachments: email.attachments ?? [],
      headers,
      dedupeKey: email.dedupeKey ?? null,
    })
    .onConflictDoNothing({ target: schema.emails.dedupeKey })
    .returning({ id: schema.emails.id });
  if (inserted.length === 0) return null;

  try {
    await enqueue("email.send", { emailId: id }, { priority: JOB_PRIORITY, maxAttempts: MAX_ATTEMPTS, businessId: email.businessId ?? undefined }, db);
  } catch (err) {
    // Inside a caller's transaction the rollback removes the row. On our own we must, or the
    // email would sit in "queued" forever with its dedupe key blocking every later attempt.
    if (!tx) await db.delete(schema.emails).where(eq(schema.emails.id, id));
    throw err;
  }
  return id;
}

/** Why an email must not go out after all, checked at send time because the opt-out may be newer than the email. */
async function blockedBecause(email: Email): Promise<string | null> {
  const reason = await suppressionFor(email.businessId, email.toEmail);
  // A hard-bounced address bounces every kind of email, and each new bounce costs the shared sending domain reputation.
  if (reason === "bounce") return SUPPRESSION_NOTES.bounce;
  if (!OPT_OUT_KINDS.has(email.kind)) return null;
  // "Not now" pauses reminders only: an estimate the same person asks for later must still reach them.
  if (reason && (reason !== "not_now" || email.kind === "follow_up")) return SUPPRESSION_NOTES[reason];
  if (email.kind !== "follow_up" || !email.leadId) return null;

  const db = await getDb();
  const [lead] = await db
    .select({ emailOptOut: schema.leads.emailOptOut, followUpStoppedAt: schema.leads.followUpStoppedAt })
    .from(schema.leads)
    .where(eq(schema.leads.id, email.leadId));
  if (lead?.emailOptOut) return SUPPRESSION_NOTES.unsubscribed;
  // Booked, answered or closed between queueing and sending: the nudge would now be wrong.
  if (lead?.followUpStoppedAt) return "Not sent: follow-ups for this request were stopped.";
  return null;
}

function toMessage(email: Email): EmailMessage {
  return {
    id: email.id,
    from: email.fromEmail,
    to: email.toEmail,
    replyTo: email.replyTo,
    subject: email.subject,
    html: email.html,
    text: email.text,
    headers: email.headers,
    attachments: email.attachments,
  };
}

/** Every change of state starts from "queued", so a late or repeated job can never undo a result. */
async function settle(emailId: string, values: Partial<Pick<Email, "status" | "provider" | "providerId" | "sentAt" | "error">>): Promise<void> {
  const db = await getDb();
  await db
    .update(schema.emails)
    .set(values)
    .where(and(eq(schema.emails.id, emailId), eq(schema.emails.status, "queued")));
}

/**
 * Job: deliver one stored email. Does nothing unless the email is still
 * queued. Throws PermanentJobError when the provider refuses the message for
 * good and a plain Error when the queue should try again.
 */
export async function deliverEmail(emailId: string): Promise<{ status: string }> {
  const db = await getDb();
  const [email] = await db.select().from(schema.emails).where(eq(schema.emails.id, emailId));
  if (!email) return { status: "missing" };
  if (email.status !== "queued") return { status: email.status };

  const blocked = await blockedBecause(email);
  if (blocked) {
    await settle(email.id, { status: "skipped", error: blocked });
    return { status: "skipped" };
  }

  try {
    const delivery = await emailDriver()(toMessage(email));
    await settle(email.id, { status: "sent", provider: delivery.provider, providerId: delivery.providerId, sentAt: new Date(), error: null });
    log.info(`${email.kind} sent via ${delivery.provider}`, { emailId: email.id });
    return { status: "sent" };
  } catch (err) {
    // Kept on the row while the queue retries, so the outbox can show why an email is late.
    await settle(email.id, { error: errorMessage(err).slice(0, 1000) });
    // A dead mailbox is dead for every sender: block it platform-wide and end any follow-ups to it.
    if (isRecipientRejection(err)) await suppress(null, email.toEmail, "bounce");
    throw err;
  }
}

/** Called by the queue once it has given up on an email. */
export async function markEmailFailed(emailId: string, error: string): Promise<void> {
  await settle(emailId, { status: "failed", error: error.slice(0, 1000) });
}
