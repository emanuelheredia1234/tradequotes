import "server-only";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { getDb, schema, type DbOrTx } from "../db/client";
import { appUrl } from "../env";
import { sign, verifySignature } from "../security/secret";

export type SuppressionReason = (typeof schema.emailSuppressions.$inferSelect)["reason"];

/** Signature purpose: a signature made for anything else never opens an unsubscribe link. */
const PURPOSE = "unsub";

/** Query parameter that turns the unsubscribe page into "not now": stop the follow-ups, keep the estimate email working. */
export const NOT_NOW_PARAM = "not_now";

/** Stronger reasons replace weaker ones; a complaint is never downgraded to an unsubscribe. */
const STRENGTH: Record<SuppressionReason, number> = { not_now: 0, unsubscribed: 1, bounce: 2, complaint: 3 };

export interface UnsubscribeLinks {
  /** One-step unsubscribe page: no login, nothing to type. */
  url: string;
  /** Same page in "not now" mode. */
  notNowUrl: string;
  /** Headers that give Gmail and Yahoo their one-click unsubscribe button (RFC 8058). */
  headers: Record<string, string>;
}

/**
 * Opt-out links for one lead. The token is the lead id plus a keyed signature,
 * so links need no table of their own, keep working for as long as the lead
 * exists (the law asks for at least 30 days) and cannot be guessed for
 * someone else's address.
 */
export async function unsubscribeLinks(leadId: string): Promise<UnsubscribeLinks> {
  const url = `${appUrl()}/u/${leadId}.${await sign(PURPOSE, leadId)}`;
  return {
    url,
    notNowUrl: `${url}?${NOT_NOW_PARAM}=1`,
    headers: { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

/** The lead id inside a token from `unsubscribeLinks`, or null when the token was not issued by this app. */
export async function verifyUnsubscribeToken(token: string): Promise<string | null> {
  // Neither part contains a dot: ids are alphanumeric with an underscore, signatures are base64url.
  const dot = token.lastIndexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const leadId = token.slice(0, dot);
  return (await verifySignature(PURPOSE, leadId, token.slice(dot + 1))) ? leadId : null;
}

/** Addresses are compared in lower case: "Dana@Example.com" must not slip past a block on "dana@example.com". */
function normalizeAddress(email: string): string {
  return email.trim().toLowerCase();
}

function scope(businessId: string | null) {
  return businessId ? eq(schema.emailSuppressions.businessId, businessId) : isNull(schema.emailSuppressions.businessId);
}

async function recordSuppression(db: DbOrTx, businessId: string | null, address: string, reason: SuppressionReason): Promise<void> {
  // Read first: the unique index cannot catch duplicates of platform-wide rows, because Postgres treats their null business as distinct.
  const [existing] = await db
    .select()
    .from(schema.emailSuppressions)
    .where(and(scope(businessId), eq(schema.emailSuppressions.email, address)));
  if (!existing) {
    await db.insert(schema.emailSuppressions).values({ id: newId("eml"), businessId, email: address, reason }).onConflictDoNothing();
  } else if (STRENGTH[reason] > STRENGTH[existing.reason]) {
    await db.update(schema.emailSuppressions).set({ reason }).where(eq(schema.emailSuppressions.id, existing.id));
  }
}

async function stopLeadEmail(db: DbOrTx, businessId: string | null, address: string, reason: SuppressionReason, now: Date): Promise<void> {
  const sameAddress = sql`lower(${schema.leads.email}) = ${address}`;
  await db
    .update(schema.leads)
    .set({
      // "Not now" pauses the reminders for this estimate; it is not an objection to email from this business.
      ...(reason === "not_now" ? {} : { emailOptOut: true }),
      followUpStoppedAt: sql`coalesce(${schema.leads.followUpStoppedAt}, ${now})`,
      followUpStopReason: sql`coalesce(${schema.leads.followUpStopReason}, ${reason})`,
      updatedAt: now,
    })
    .where(businessId ? and(eq(schema.leads.businessId, businessId), sameAddress) : sameAddress);
}

/**
 * Stops email to an address, effective immediately. With a business id the
 * block is for that sender only (an unsubscribe or "not now"); with null it
 * applies to every business on the platform (hard bounces, spam complaints).
 * Every lead with that address has its follow-up sequence ended as well.
 */
export async function suppress(businessId: string | null, email: string, reason: SuppressionReason): Promise<void> {
  const address = normalizeAddress(email);
  if (!address) return;
  const db = await getDb();
  await db.transaction(async (tx) => {
    await recordSuppression(tx, businessId, address, reason);
    await stopLeadEmail(tx, businessId, address, reason, new Date());
  });
}

/** The strongest reason this address is blocked for a business (its own rows and platform-wide ones), or null. */
export async function suppressionFor(businessId: string | null, email: string): Promise<SuppressionReason | null> {
  const db = await getDb();
  const sender = businessId ? or(eq(schema.emailSuppressions.businessId, businessId), isNull(schema.emailSuppressions.businessId)) : isNull(schema.emailSuppressions.businessId);
  const rows = await db
    .select({ reason: schema.emailSuppressions.reason })
    .from(schema.emailSuppressions)
    .where(and(sender, eq(schema.emailSuppressions.email, normalizeAddress(email))));
  return rows.reduce<SuppressionReason | null>((worst, row) => (worst && STRENGTH[worst] >= STRENGTH[row.reason] ? worst : row.reason), null);
}

/**
 * Lifts a customer's own opt-out for one business, for when they ask that
 * business for something again (a new quote request is fresh consent). Blocks
 * the customer did not choose, bounces and complaints, stay in place.
 */
export async function resubscribe(businessId: string, email: string): Promise<void> {
  const db = await getDb();
  await db
    .delete(schema.emailSuppressions)
    .where(
      and(
        eq(schema.emailSuppressions.businessId, businessId),
        eq(schema.emailSuppressions.email, normalizeAddress(email)),
        or(eq(schema.emailSuppressions.reason, "unsubscribed"), eq(schema.emailSuppressions.reason, "not_now")),
      ),
    );
}
