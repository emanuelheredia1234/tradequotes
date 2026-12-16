import { vi } from "vitest";
import { NextRequest } from "next/server";
import { getDb, schema } from "@/server/db/client";
import { resetEnvCache } from "@/server/env";
import { resetRateLimits } from "@/server/security/rate-limit";
import type { OutgoingEmail } from "@/server/email/types";

export const ORIGIN = "http://localhost:5000";

export interface CookieWrite {
  name: string;
  value: string;
  options: { httpOnly?: boolean; secure?: boolean; sameSite?: string; path?: string; maxAge?: number };
}

/** Stands in for the cookie store of `next/headers`, which only exists inside a real request. */
export const cookieJar = {
  writes: [] as CookieWrite[],
  set(name: string, value: string, options: CookieWrite["options"] = {}) {
    this.writes.push({ name, value, options });
  },
  get(): undefined {
    return undefined;
  },
  last(): CookieWrite | undefined {
    return this.writes.at(-1);
  },
};

/** Emails handed to the (mocked) outbox, in order. */
export const outbox: OutgoingEmail[] = [];

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string | string[] | undefined>> }) => Promise<Response>;

interface CallOptions {
  method?: "POST" | "PATCH";
  ip?: string;
  /** Raw session token sent as the session cookie. */
  session?: string;
  headers?: Record<string, string>;
}

export interface Reply<T> {
  status: number;
  headers: Headers;
  data: T;
  error: { code: string; message: string; fields?: Record<string, string> } | undefined;
}

/** Calls a route handler the way the browser client does: same-origin JSON. */
export async function call<T = Record<string, unknown>>(handler: Handler, path: string, body: unknown, opts: CallOptions = {}): Promise<Reply<T>> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    origin: ORIGIN,
    "x-forwarded-for": opts.ip ?? "203.0.113.7",
    "user-agent": "vitest",
    ...opts.headers,
  };
  if (opts.session) headers.cookie = `tq_session=${opts.session}`;
  const req = new NextRequest(ORIGIN + path, { method: opts.method ?? "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await handler(req, { params: Promise.resolve({}) });
  const data = (await res.json()) as T & { error?: Reply<T>["error"] };
  return { status: res.status, headers: res.headers, data, error: data.error };
}

/** Empties everything these tests touch and restores the default environment. */
export async function resetState(): Promise<void> {
  const db = await getDb();
  await db.delete(schema.jobs);
  // Sessions, reset tokens, businesses and their services go with their user.
  await db.delete(schema.users);
  cookieJar.writes.length = 0;
  outbox.length = 0;
  resetRateLimits();
  delete process.env.ALLOW_SIGNUP;
  delete process.env.ADMIN_EMAILS;
  process.env.APP_URL = ORIGIN;
  resetEnvCache();
}

export function setEnv(values: Record<string, string>): void {
  Object.assign(process.env, values);
  resetEnvCache();
}

/** The reset token inside the most recent password-reset email. */
export function lastResetToken(): string {
  const email = outbox.filter((e) => e.kind === "password_reset").at(-1);
  const match = email?.rendered.text.match(/\/reset-password\/([\w-]+)/);
  if (!match) throw new Error("No password reset email was queued.");
  return match[1];
}

/** The reset token from a request made through the forgot route, which answers before the email is queued. */
export function nextResetToken(): Promise<string> {
  return vi.waitFor(() => lastResetToken(), { timeout: 5000, interval: 20 });
}
