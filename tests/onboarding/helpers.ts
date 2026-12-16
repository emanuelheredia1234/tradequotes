import { NextRequest } from "next/server";
import { getDb, schema } from "@/server/db/client";
import { resetRateLimits } from "@/server/security/rate-limit";

export const ORIGIN = "http://localhost:5000";

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string | string[] | undefined>> }) => Promise<Response>;

export interface Reply<T> {
  status: number;
  data: T;
  error: { code: string; message: string; fields?: Record<string, string> } | undefined;
  /** The raw body, for checks that nothing private leaked into it. */
  text: string;
}

/** Calls a route handler the way the browser does: same-origin JSON with the session cookie. */
export async function request<T = Record<string, unknown>>(
  handler: Handler,
  opts: { method?: "GET" | "POST"; path: string; cookie?: string; body?: unknown; params?: Record<string, string> },
): Promise<Reply<T>> {
  const headers: Record<string, string> = { origin: ORIGIN, "x-forwarded-for": "203.0.113.9" };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(ORIGIN + opts.path, { method: opts.method ?? (opts.body === undefined ? "GET" : "POST"), headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  const data = (text ? JSON.parse(text) : null) as T & { error?: Reply<T>["error"] };
  return { status: res.status, data, error: data?.error, text };
}

/** Clears what these tests create so each test starts from an empty database. */
export async function resetAll(): Promise<void> {
  const db = await getDb();
  await db.delete(schema.jobs);
  await db.delete(schema.events);
  await db.delete(schema.emails);
  await db.delete(schema.users);
  resetRateLimits();
}
