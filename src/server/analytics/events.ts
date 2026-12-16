import "server-only";
import type { EventType } from "@/lib/types";
import { getDb, schema, type DbOrTx } from "../db/client";
import { normalizeCode } from "../links/service";
import { logger } from "../log";

const log = logger("analytics");

export interface TrackEvent {
  businessId: string;
  type: EventType;
  leadId?: string | null;
  /** Random per-browser id from the quote form. Anything that is not such an id is discarded. */
  visitorId?: string | null;
  linkCode?: string | null;
  meta?: Record<string, unknown>;
}

type MetaValue = string | number | boolean | null | MetaValue[] | { [key: string]: MetaValue };

const VISITOR_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** Keys are identifiers: no markup, spaces or control characters, and never `__proto__`. */
const META_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const MAX_META_BYTES = 2048;
const MAX_KEYS = 24;
const MAX_ITEMS = 20;
const MAX_STRING = 200;
const MAX_DEPTH = 2;

/** Keys that name contact details. Matched anywhere in the key, so `customerEmail` and `first_name` are caught too. */
const PERSONAL_KEY = /mail|phone|mobile|name|address|street/i;
const EMAIL_LIKE = /[^\s@]@[^\s@]/;
/** A phone number inside other text: ten digits in a row, or the 3-3-4 North American shape with separators. */
const PHONE_INSIDE = /\d{10,}|\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
/** Control characters, and the bidirectional overrides that could make a value read differently on the dashboard. */
const UNPRINTABLE = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu;

/** A string that is a phone number or contains one, whatever key it arrived under. */
function phoneLike(value: string): boolean {
  return (/^[+\d\s().-]+$/.test(value) && value.replace(/\D/g, "").length >= 10) || PHONE_INSIDE.test(value);
}

function sanitizeValue(value: unknown, depth: number): MetaValue | undefined {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    const text = value.replace(UNPRINTABLE, " ").trim().slice(0, MAX_STRING);
    return EMAIL_LIKE.test(text) || phoneLike(text) ? undefined : text;
  }
  if (depth >= MAX_DEPTH || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ITEMS)
      .map((item) => sanitizeValue(item, depth + 1))
      .filter((item): item is MetaValue => item !== undefined);
  }
  return sanitizeObject(value as Record<string, unknown>, depth + 1);
}

function sanitizeObject(input: Record<string, unknown>, depth: number): { [key: string]: MetaValue } {
  const out: { [key: string]: MetaValue } = {};
  for (const [key, raw] of Object.entries(input).slice(0, MAX_KEYS)) {
    if (!META_KEY.test(key)) continue;
    // A flag such as `hasPhone` says nothing about the person; any other value under a contact-detail key goes.
    if (PERSONAL_KEY.test(key) && typeof raw !== "boolean") continue;
    const value = sanitizeValue(raw, depth);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * Event details that are safe to keep: no contact details (by key name or by
 * the look of the value), bounded strings, lists and nesting, and at most
 * about 2 KB in total. Entries are dropped from the end until it fits.
 */
export function sanitizeMeta(meta: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return {};
  const clean = sanitizeObject(meta, 0);
  const keys = Object.keys(clean);
  while (Buffer.byteLength(JSON.stringify(clean)) > MAX_META_BYTES) {
    const last = keys.pop();
    if (last === undefined) break;
    delete clean[last];
  }
  return clean;
}

/** Values the quote form may send: short tokens, numbers and flags. Free text never comes from the browser. */
const PUBLIC_TOKEN = /^[A-Za-z0-9_.:-]{0,64}$/;
const MAX_PUBLIC_KEYS = 12;

/**
 * Details of an event posted by a browser. Flat (no lists or objects), at most
 * 12 entries, and strings limited to 64 characters of letters, digits and
 * `_ . : -`, so nothing a stranger posts can become markup, a sentence or a
 * blob on the dashboard. The general rules of `sanitizeMeta` apply on top.
 */
export function sanitizePublicMeta(meta: unknown): Record<string, unknown> {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return {};
  const flat: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(meta).slice(0, MAX_PUBLIC_KEYS)) {
    if (!META_KEY.test(key)) continue;
    if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && PUBLIC_TOKEN.test(value))) {
      flat[key] = value;
    }
  }
  return sanitizeMeta(flat);
}

/** The driver's own message. Drizzle's wrapper message repeats the statement and its parameters, which do not belong in logs. */
export function rootMessage(err: unknown): string {
  let current: unknown = err;
  for (let i = 0; i < 5 && current instanceof Error && current.cause instanceof Error; i++) current = current.cause;
  return current instanceof Error ? current.message.slice(0, 200) : "unknown error";
}

/**
 * Records one analytics event. Never throws: a failed write is logged and the
 * request that caused it carries on.
 */
export async function track(event: TrackEvent, tx?: DbOrTx): Promise<void> {
  try {
    const row = {
      businessId: event.businessId,
      type: event.type,
      leadId: event.leadId ?? null,
      visitorId: event.visitorId && VISITOR_ID.test(event.visitorId) ? event.visitorId : null,
      linkCode: normalizeCode(event.linkCode),
      meta: sanitizeMeta(event.meta),
    };
    if (tx) {
      // A savepoint: in Postgres a failed statement would otherwise abort the caller's whole transaction.
      await tx.transaction(async (savepoint) => {
        await savepoint.insert(schema.events).values(row);
      });
    } else {
      const db = await getDb();
      await db.insert(schema.events).values(row);
    }
  } catch (err) {
    log.warn("event not recorded", { type: event.type, error: rootMessage(err) });
  }
}
