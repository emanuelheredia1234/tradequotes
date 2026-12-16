import { NextRequest } from "next/server";
import { ORIGIN } from "../media/helpers";

export { createTenant, createUser, photo, useLocalStorage, type Tenant } from "../media/helpers";

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string | string[] | undefined>> }) => Promise<Response>;

export interface RequestOptions {
  cookie?: string;
  /** Defaults to this site; set another value to act as a cross-site page. */
  origin?: string | null;
  ip?: string;
  signal?: AbortSignal;
}

/** Calls a route handler the way the dashboard does: same-origin JSON with the session cookie. */
export function send(handler: Handler, method: "GET" | "POST" | "PATCH", path: string, body: unknown, opts: RequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { "x-forwarded-for": opts.ip ?? "198.51.100.20" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  if (opts.cookie) headers.cookie = opts.cookie;
  const req = new NextRequest(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: opts.signal });
  return handler(req, { params: Promise.resolve({}) });
}

export async function jsonOf<T = Record<string, unknown>>(res: Response): Promise<T & { error?: { code: string; message: string; fields?: Record<string, string> } }> {
  return (await res.json()) as T & { error?: { code: string; message: string; fields?: Record<string, string> } };
}

export const bytes = async (res: Response) => Buffer.from(await res.arrayBuffer());
