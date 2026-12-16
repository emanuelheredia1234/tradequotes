import { NextRequest } from "next/server";
import { getDb, schema } from "@/server/db/client";
import { SESSION_COOKIE, createSession } from "@/server/auth/session";
import { createBusiness } from "@/server/businesses/service";
import { newId, newToken } from "@/lib/ids";
import type { Business, User } from "@/server/db/schema";

export const ORIGIN = "http://localhost:5000";

export interface Tenant {
  user: User;
  business: Business;
  /** Cookie header value of a signed-in session for `user`. */
  cookie: string;
}

let counter = 0;

/** A signed-in contractor whose business starts with the standard price book for `tradeId`. */
export async function createTenant(name: string, tradeId = "kitchen-bath-remodeling"): Promise<Tenant> {
  const db = await getDb();
  counter += 1;
  const [user] = await db
    .insert(schema.users)
    .values({ id: newId("usr"), email: `settings-b-${counter}-${newToken(4).toLowerCase()}@example.com`, passwordHash: "not-a-real-hash", name: `Owner ${counter}` })
    .returning();
  const { token } = await createSession(user.id);
  const business = await createBusiness(user, { name, tradeId, timezone: "America/New_York" });
  return { user, business, cookie: `${SESSION_COOKIE}=${token}` };
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string | string[] | undefined>> }) => Promise<Response>;

export interface Reply<T> {
  status: number;
  data: T;
  error: { code: string; message: string; fields?: Record<string, string> } | undefined;
}

/** Calls a route handler as the dashboard does: same-origin JSON with the session cookie. */
export async function call<T = Record<string, unknown>>(
  handler: Handler,
  opts: { method: "GET" | "POST" | "PATCH" | "DELETE"; path: string; cookie?: string; body?: unknown; params?: Record<string, string> },
): Promise<Reply<T>> {
  const headers: Record<string, string> = { origin: ORIGIN, "x-forwarded-for": "203.0.113.50" };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.cookie) headers.cookie = opts.cookie;
  const req = new NextRequest(ORIGIN + opts.path, { method: opts.method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
  const data = (await res.json()) as T & { error?: Reply<T>["error"] };
  return { status: res.status, data, error: data.error };
}

/** A quote request for `serviceId`, so the service counts as referenced. */
export async function addLead(business: Business, serviceId: string | null, serviceName = "Some work"): Promise<string> {
  const db = await getDb();
  const id = newId("led");
  await db.insert(schema.leads).values({ id, businessId: business.id, publicToken: newToken(), name: "Pat Customer", email: `pat-${id.slice(-6).toLowerCase()}@example.com`, serviceId, serviceName });
  return id;
}

/** A confirmed booking between two instants. */
export async function addBooking(business: Business, startsAt: Date, endsAt: Date): Promise<void> {
  const db = await getDb();
  const leadId = await addLead(business, null);
  await db.insert(schema.bookings).values({ id: newId("bkg"), businessId: business.id, leadId, startsAt, endsAt, timezone: business.timezone, manageToken: newToken() });
}
