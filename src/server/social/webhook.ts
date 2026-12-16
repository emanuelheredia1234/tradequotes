import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { getDb, schema } from "../db/client";
import { env } from "../env";
import { enqueue } from "../jobs/queue";
import { errorMessage, logger } from "../log";
import { markNeedsReconnect } from "./accounts";
import { isRecord, sanitise } from "./normalise";
import { findPostByProviderIds, recordWebhookIds, requestSync } from "./publish";
import { isSocialPlatform } from "./types";

const log = logger("social");

/**
 * Receiver for the provider's webhooks.
 *
 * A delivery is only a trigger: an upload event queues a status read of the
 * post (the status endpoint carries the error codes and every platform, the
 * webhook does not), and an account event queues a re-read of the profile.
 * Nothing in a payload is trusted beyond identifying what to read again.
 */

export const WEBHOOK_PROVIDER = "upload-post";

/** Deliveries signed longer ago than this are refused as replays (the provider's own guidance is about 5 minutes). */
export const SIGNATURE_TOLERANCE_S = 300;

export interface WebhookReply {
  status: number;
  body: Record<string, unknown>;
}

function signatureMatches(secrets: readonly string[], timestamp: string, rawBody: Uint8Array, given: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(given)) return false;
  const signature = Buffer.from(given, "hex");
  // Every secret is checked, so the time taken does not tell which one matched.
  let matched = false;
  for (const secret of secrets) {
    const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest();
    if (timingSafeEqual(expected, signature)) matched = true;
  }
  return matched;
}

/**
 * The signing secrets in force. Rotation takes effect at the provider at once,
 * so during a switch the variable holds the new and the old secret separated
 * by a comma, and either signature is accepted.
 */
function signingSecrets(): string[] {
  return (env().UPLOAD_POST_WEBHOOK_SECRET ?? "")
    .split(",")
    .map((secret) => secret.trim())
    .filter(Boolean);
}

/** Event names arrive with underscores in the documentation and with dots in the published schema. */
function eventName(payload: Record<string, unknown>, header: string | null): string {
  const value = typeof payload.event === "string" ? payload.event : (header ?? "");
  return value.trim().toLowerCase().replace(/\./g, "_");
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The business whose provider profile has this name. Unknown names (another environment's test profiles) resolve to null. */
async function businessIdForProfile(profile: string): Promise<string | null> {
  const db = await getDb();
  const [row] = await db
    .select({ id: schema.businesses.id })
    .from(schema.businesses)
    .where(sql`${schema.businesses.social}->>'profile' = ${profile}`)
    .limit(1);
  return row?.id ?? null;
}

async function onUploadCompleted(payload: Record<string, unknown>): Promise<string> {
  const ids = { externalId: text(payload.external_id), jobId: text(payload.job_id), requestId: text(payload.request_id) };
  const found = await findPostByProviderIds(ids);
  if (!found) return "unknown post";
  const profile = text(payload.profile_username);
  if (profile) {
    // Ids are ours, but the profile must agree too: a delivery about another tenant never touches this post.
    const owner = await businessIdForProfile(profile);
    if (owner !== found.post.businessId) return "profile does not match the post";
  }
  // A scheduled job reveals the request id it ran under only here and in the status read; an upload whose
  // answer was lost is proven received here.
  if (ids.requestId) await recordWebhookIds(found, ids.requestId);
  if (found.post.status === "canceled") return "post was canceled";
  // One delivery per platform arrives within seconds of each other; they collapse into one read.
  await requestSync(found.post);
  return "status read queued";
}

async function onAccountEvent(event: string, payload: Record<string, unknown>): Promise<string> {
  const profile = text(payload.profile_username);
  if (!profile) return "no profile";
  const businessId = await businessIdForProfile(profile);
  if (!businessId) return "unknown profile";
  const platform = text(payload.platform)?.toLowerCase() ?? null;
  // Flag a dead connection at once so the dashboard stops offering it; the profile read confirms it.
  if (event === "social_account_reauth_required" && isSocialPlatform(platform)) await markNeedsReconnect(businessId, [platform]);
  await enqueue("social.sync", { businessId }, { dedupeKey: `social.sync:${businessId}`, delayMs: 5000, businessId });
  return "account sync queued";
}

/**
 * Verifies and handles one delivery. Signature and timestamp are checked over
 * the raw bytes before anything is parsed. Each delivery id is processed once;
 * if processing fails the record is removed again and the provider is asked
 * to retry (5xx), so a failure is never swallowed by the de-duplication.
 */
export async function handleWebhook(headers: Headers, rawBody: Uint8Array, now: number = Date.now()): Promise<WebhookReply> {
  const secrets = signingSecrets();
  if (!secrets.length) return { status: 503, body: { error: "webhooks are not configured" } };

  const timestamp = headers.get("x-upload-post-timestamp")?.trim() ?? "";
  const signature = (headers.get("x-upload-post-signature") ?? "").trim().replace(/^sha256=/i, "");
  if (!signature || !/^\d{1,12}$/.test(timestamp)) return { status: 401, body: { error: "missing signature" } };
  if (!signatureMatches(secrets, timestamp, rawBody, signature)) return { status: 401, body: { error: "invalid signature" } };
  if (Math.abs(now / 1000 - Number(timestamp)) > SIGNATURE_TOLERANCE_S) return { status: 400, body: { error: "stale timestamp" } };

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(rawBody).toString("utf8"));
  } catch {
    return { status: 400, body: { error: "invalid JSON" } };
  }
  if (!isRecord(parsed)) return { status: 400, body: { error: "invalid payload" } };

  const deliveryId = headers.get("x-upload-post-delivery")?.trim().slice(0, 200) || null;
  const event = eventName(parsed, headers.get("x-upload-post-event"));
  const db = await getDb();
  const id = newId("whk");
  // Stored without the operator's email and other account-wide fields.
  const claimed = await db
    .insert(schema.webhookEvents)
    .values({ id, provider: WEBHOOK_PROVIDER, externalId: deliveryId, payload: sanitise(parsed) })
    .onConflictDoNothing({ target: [schema.webhookEvents.provider, schema.webhookEvents.externalId] })
    .returning({ id: schema.webhookEvents.id });
  if (!claimed.length) return { status: 200, body: { ok: true, duplicate: true } };

  try {
    let outcome: string;
    if (event === "upload_completed") outcome = await onUploadCompleted(parsed);
    else if (event.startsWith("social_account_")) outcome = await onAccountEvent(event, parsed);
    else outcome = "ignored";
    await db.update(schema.webhookEvents).set({ processedAt: new Date() }).where(eq(schema.webhookEvents.id, id));
    log.debug("webhook handled", { event, outcome });
    return { status: 200, body: { ok: true } };
  } catch (err) {
    // Best effort: if the database is down this fails too, and the provider's retry is then answered as a duplicate.
    await db
      .delete(schema.webhookEvents)
      .where(eq(schema.webhookEvents.id, id))
      .catch(() => undefined);
    log.error("webhook processing failed", { event, error: errorMessage(err) });
    return { status: 503, body: { error: "try again later" } };
  }
}
