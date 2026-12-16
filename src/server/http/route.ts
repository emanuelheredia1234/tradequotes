import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { HttpError, badRequest, forbidden, tooManyRequests, unauthorized } from "./errors";
import { readBodyCapped } from "./body";
import { rateLimit, type RateLimitRule } from "../security/rate-limit";
import { findSessionUser, SESSION_COOKIE } from "../auth/session";
import { businessForUser, isAdmin } from "../auth/current";
import { appUrl, trustedProxyHops } from "../env";
import { logger, errorMessage } from "../log";
import type { Business, User } from "../db/schema";

const log = logger("http");

type Params = Record<string, string | string[] | undefined>;

interface BaseContext<B, Q, P extends Params> {
  req: NextRequest;
  params: P;
  body: B;
  query: Q;
  ip: string;
}

export interface PublicContext<B, Q, P extends Params> extends BaseContext<B, Q, P> {
  user: User | null;
}

export interface AppContext<B, Q, P extends Params> extends BaseContext<B, Q, P> {
  user: User;
  business: Business;
}

export interface UserContext<B, Q, P extends Params> extends BaseContext<B, Q, P> {
  user: User;
}

interface Options<B, Q> {
  /** Zod schema for the JSON body (POST/PUT/PATCH/DELETE). */
  body?: z.ZodType<B>;
  /** Zod schema for the query string. */
  query?: z.ZodType<Q>;
  /** Per-IP limit applied before anything else. */
  limit?: RateLimitRule & { name: string };
  /** Largest JSON body accepted, in bytes (default `MAX_JSON_BYTES`). */
  maxBodyBytes?: number;
  /**
   * Dashboard routes only: a limit per business on top of the per-IP one. The
   * address is whatever a client says it is (see clientIp), so work that costs
   * real money (model calls, renders, emails) is also capped for the account.
   */
  perBusiness?: RateLimitRule & { name: string };
}

/**
 * Far above any form this app sends (the largest, the website step with its
 * kept reviews, stays under 200 KB), and small enough that parsing it costs
 * nothing worth attacking.
 */
export const MAX_JSON_BYTES = 512 * 1024;

type Result = Response | Record<string, unknown> | unknown[] | null | void;
type NextHandler = (req: NextRequest, ctx: { params: Promise<Params> }) => Promise<Response>;

/**
 * The visitor's address, for rate limits and spam checks. Each proxy appends
 * the address it was connected from to X-Forwarded-For, so with
 * TRUSTED_PROXY_HOPS set to the number of proxies in front of the app the
 * entry that many places from the end is the real visitor. Unset, the first
 * entry is used: a client can forge it, but it never files every visitor
 * under the proxy's own address, which would let one busy hour lock all
 * customers out of the rate-limited quote form.
 */
export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    const trusted = trustedProxyHops();
    const pick = trusted > 0 ? hops[Math.max(0, hops.length - trusted)] : hops[0];
    if (pick) return pick;
  }
  return req.headers.get("x-real-ip")?.trim() || "0.0.0.0";
}

/**
 * Cookie-authenticated writes must come from our own pages. Browsers always
 * send Origin on cross-site POSTs, so a mismatching Origin (or a cross-site
 * Sec-Fetch-Site when Origin is absent) is rejected.
 */
function assertSameOrigin(req: NextRequest): void {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
  const origin = req.headers.get("origin");
  if (origin) {
    let host: string;
    try {
      host = new URL(origin).host;
    } catch {
      throw forbidden("Invalid request origin.");
    }
    const allowed = new Set<string>([new URL(appUrl()).host]);
    const forwardedHost = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    if (forwardedHost) allowed.add(forwardedHost.split(",")[0].trim());
    if (!allowed.has(host)) throw forbidden("Cross-site requests are not allowed.");
    return;
  }
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") throw forbidden("Cross-site requests are not allowed.");
}

function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

async function parseBody<B>(req: NextRequest, schema: z.ZodType<B> | undefined, maxBytes: number): Promise<B> {
  if (!schema) return undefined as B;
  const bytes = await readBodyCapped(req, maxBytes);
  let raw: unknown;
  try {
    const text = bytes.toString("utf8");
    raw = text ? JSON.parse(text) : {};
  } catch {
    throw badRequest("The request body is not valid JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw badRequest("Please check the highlighted fields.", fieldErrors(parsed.error));
  return parsed.data;
}

function parseQuery<Q>(req: NextRequest, schema: z.ZodType<Q> | undefined): Q {
  if (!schema) return undefined as Q;
  const parsed = schema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) throw badRequest("Invalid query parameters.", fieldErrors(parsed.error));
  return parsed.data;
}

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) {
    const headers: Record<string, string> = {};
    const retry = (err as HttpError & { retryAfterSeconds?: number }).retryAfterSeconds;
    if (retry) headers["Retry-After"] = String(retry);
    return NextResponse.json({ error: { code: err.code, message: err.message, fields: err.fields } }, { status: err.status, headers });
  }
  log.error("unhandled route error: " + errorMessage(err), { stack: err instanceof Error ? err.stack?.split("\n").slice(0, 6).join("\n") : undefined });
  return NextResponse.json({ error: { code: "internal", message: "Something went wrong on our side. Please try again." } }, { status: 500 });
}

function toResponse(result: Result): Response {
  if (result instanceof Response) return result;
  if (result === undefined || result === null) return NextResponse.json({ ok: true });
  return NextResponse.json(result);
}

function build<B, Q, P extends Params, C extends BaseContext<B, Q, P>>(
  opts: Options<B, Q>,
  resolve: (req: NextRequest, base: BaseContext<B, Q, P>) => Promise<C>,
  handler: (ctx: C) => Promise<Result>,
): NextHandler {
  return async (req, routeCtx) => {
    try {
      const ip = clientIp(req);
      if (opts.limit) {
        const r = rateLimit(opts.limit.name, ip, opts.limit);
        if (!r.ok) throw tooManyRequests(r.retryAfterSeconds);
      }
      const params = ((await routeCtx?.params) ?? {}) as P;
      const base: BaseContext<B, Q, P> = { req, params, body: undefined as B, query: parseQuery(req, opts.query), ip };
      const ctx = await resolve(req, base);
      ctx.body = await parseBody(req, opts.body, opts.maxBodyBytes ?? MAX_JSON_BYTES);
      return toResponse(await handler(ctx));
    } catch (err) {
      return errorResponse(err);
    }
  };
}

/** Open endpoint (quote form, estimate page, webhooks). No session required; no CSRF check. */
export function publicRoute<B = undefined, Q = undefined, P extends Params = Params>(
  opts: Options<B, Q>,
  handler: (ctx: PublicContext<B, Q, P>) => Promise<Result>,
): NextHandler {
  return build<B, Q, P, PublicContext<B, Q, P>>(opts, async (_req, base) => ({ ...base, user: null }), handler);
}

/** Signed-in user, no business required (account setup, sign-out). */
export function userRoute<B = undefined, Q = undefined, P extends Params = Params>(
  opts: Options<B, Q>,
  handler: (ctx: UserContext<B, Q, P>) => Promise<Result>,
): NextHandler {
  return build<B, Q, P, UserContext<B, Q, P>>(
    opts,
    async (req, base) => {
      assertSameOrigin(req);
      const user = await findSessionUser(req.cookies.get(SESSION_COOKIE)?.value);
      if (!user) throw unauthorized();
      return { ...base, user };
    },
    handler,
  );
}

/** Dashboard endpoint: signed-in contractor acting on their own business. */
export function appRoute<B = undefined, Q = undefined, P extends Params = Params>(
  opts: Options<B, Q>,
  handler: (ctx: AppContext<B, Q, P>) => Promise<Result>,
): NextHandler {
  return build<B, Q, P, AppContext<B, Q, P>>(
    opts,
    async (req, base) => {
      assertSameOrigin(req);
      const user = await findSessionUser(req.cookies.get(SESSION_COOKIE)?.value);
      if (!user) throw unauthorized();
      const business = await businessForUser(user.id);
      if (!business) throw forbidden("Finish setting up your business first.");
      if (opts.perBusiness) {
        const r = rateLimit(opts.perBusiness.name, business.id, opts.perBusiness);
        if (!r.ok) throw tooManyRequests(r.retryAfterSeconds);
      }
      return { ...base, user, business };
    },
    handler,
  );
}

/** Platform operator endpoint. */
export function adminRoute<B = undefined, Q = undefined, P extends Params = Params>(
  opts: Options<B, Q>,
  handler: (ctx: UserContext<B, Q, P>) => Promise<Result>,
): NextHandler {
  return build<B, Q, P, UserContext<B, Q, P>>(
    opts,
    async (req, base) => {
      assertSameOrigin(req);
      const user = await findSessionUser(req.cookies.get(SESSION_COOKIE)?.value);
      if (!user) throw unauthorized();
      if (!isAdmin(user)) throw forbidden();
      return { ...base, user };
    },
    handler,
  );
}
