import type { NextRequest } from "next/server";
import { suppress, NOT_NOW_PARAM } from "@/server/email/unsubscribe";
import { clientIp } from "@/server/http/route";
import { leadByUnsubscribeToken } from "@/server/leads/view";
import { logger } from "@/server/log";
import { rateLimit } from "@/server/security/rate-limit";

export const dynamic = "force-dynamic";

const log = logger("unsubscribe");

// Mail providers send one-click requests from a few shared addresses, so the limit is generous; tokens are signed, so guessing is not the risk.
const LIMIT = { limit: 120, windowMs: 60_000 };

const HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };

function plain(status: number, body: string): Response {
  return new Response(body, { status, headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
}

const notNow = (req: NextRequest) => req.nextUrl.searchParams.get(NOT_NOW_PARAM) === "1";

/**
 * The link in an email. Opening it never unsubscribes by itself, because
 * link scanners and previews open links too: it leads to a page with a button.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/u/[token]">): Promise<Response> {
  const { token } = await ctx.params;
  const location = `/unsubscribe/${encodeURIComponent(token)}${notNow(req) ? `?${NOT_NOW_PARAM}=1` : ""}`;
  return new Response(null, { status: 303, headers: { ...HEADERS, Location: location } });
}

/**
 * Performs the opt-out. Called by Gmail and Yahoo for their one-click button
 * (RFC 8058: body "List-Unsubscribe=One-Click", no cookies, any origin) and by
 * the button on the unsubscribe page. Repeating it changes nothing.
 */
export async function POST(req: NextRequest, ctx: RouteContext<"/u/[token]">): Promise<Response> {
  if (!rateLimit("unsubscribe", clientIp(req), LIMIT).ok) return plain(429, "Too many requests. Please try again in a minute.");
  const { token } = await ctx.params;
  const found = await leadByUnsubscribeToken(token);
  if (!found) return plain(404, "This unsubscribe link is no longer valid.");
  const { lead, business } = found;
  const reason = notNow(req) ? "not_now" : "unsubscribed";
  await suppress(business.id, lead.email, reason);
  log.info("email opt-out", { businessId: business.id, leadId: lead.id, reason });
  return plain(
    200,
    reason === "not_now" ? `Done. You will not get more reminders about this estimate from ${business.name}.` : `You are unsubscribed from estimate emails and follow-ups from ${business.name}.`,
  );
}
