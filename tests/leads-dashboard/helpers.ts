import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { newId, newToken } from "@/lib/ids";
import { getDb, schema } from "@/server/db/client";
import type { Business, Estimate, Lead } from "@/server/db/schema";
import { createTenant as createBareTenant, type Tenant } from "../media/helpers";

export type { Tenant };

/** A signed-in contractor whose business has the postal address customer emails require by law. */
export async function createTenant(name: string): Promise<Tenant> {
  const tenant = await createBareTenant(name);
  const db = await getDb();
  const [business] = await db
    .update(schema.businesses)
    .set({ addressLine: "12 Oak Street", city: "Austin", region: "TX", postalCode: "78701", phone: "5125550100" })
    .where(eq(schema.businesses.id, tenant.business.id))
    .returning();
  return { ...tenant, business };
}

export const ORIGIN = "http://localhost:5000";

type Handler<P> = (req: NextRequest, ctx: { params: Promise<P> }) => Promise<Response>;

export interface Reply<T> {
  status: number;
  data: T;
  error: { code: string; message: string; fields?: Record<string, string> } | undefined;
  headers: Headers;
}

/** Calls a route handler the way the dashboard does: same-origin JSON with the session cookie. */
export async function call<T = Record<string, unknown>, P extends Record<string, string> = { id: string }>(
  handler: Handler<P>,
  opts: { method: "GET" | "POST" | "PATCH"; path: string; params: P; cookie?: string; body?: unknown },
): Promise<Reply<T>> {
  const headers: Record<string, string> = { origin: ORIGIN, "x-forwarded-for": "203.0.113.9" };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(ORIGIN + opts.path, { method: opts.method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await handler(req, { params: Promise.resolve(opts.params) });
  const data = (await res.json()) as T & { error?: Reply<T>["error"] };
  return { status: res.status, data, error: data.error, headers: res.headers };
}

let seq = 0;

export type LeadSeed = Partial<typeof schema.leads.$inferInsert>;
export type EstimateSeed = Partial<typeof schema.estimates.$inferInsert>;

/** A quote request created `minutesAgo` minutes ago, optionally with an estimate. */
export async function seedLead(business: Business, lead: LeadSeed = {}, estimate: EstimateSeed | null = null, minutesAgo = 60): Promise<{ lead: Lead; estimate: Estimate | null }> {
  const db = await getDb();
  seq += 1;
  const createdAt = new Date(Date.now() - minutesAgo * 60_000);
  const [row] = await db
    .insert(schema.leads)
    .values({
      id: newId("led"),
      businessId: business.id,
      publicToken: newToken(24),
      status: "needs_review",
      name: `Customer ${seq}`,
      email: `customer${seq}@example.com`,
      serviceName: "Roof repair",
      postalCode: "78701",
      createdAt,
      updatedAt: createdAt,
      ...lead,
    })
    .returning();
  if (!estimate) return { lead: row, estimate: null };
  const [est] = await db
    .insert(schema.estimates)
    .values({
      id: newId("est"),
      businessId: business.id,
      leadId: row.id,
      version: 1,
      status: "pending_review",
      lineItems: [
        {
          id: newId("itm"),
          name: "Roof repair",
          description: "",
          quantity: 1,
          unitLabel: "per job",
          unitLowCents: 50_000,
          unitHighCents: 90_000,
          totalLowCents: 50_000,
          totalHighCents: 90_000,
          basis: "price_book",
          serviceKey: "roof_repair",
        },
      ],
      totalLowCents: 50_000,
      totalHighCents: 90_000,
      tiers: [{ key: "basic", label: "Basic", totalLowCents: 40_000, totalHighCents: 70_000, selected: true }],
      summary: "Repair of the damaged section.",
      validUntil: new Date(Date.now() + 30 * 86_400_000),
      createdAt,
      ...estimate,
    })
    .returning();
  return { lead: row, estimate: est };
}

/** A local date `days` from today in the given zone, yyyy-mm-dd. */
export function dateIn(days: number, timezone = "America/New_York"): string {
  const date = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
