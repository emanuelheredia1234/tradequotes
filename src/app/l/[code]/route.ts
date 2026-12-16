import type { NextRequest } from "next/server";
import { afterResponse } from "@/server/analytics/defer";
import { rootMessage } from "@/server/analytics/events";
import { clientIp } from "@/server/http/route";
import { destinationFor, inAppBrowser, lookupLink, recordClick, type ResolvedLink } from "@/server/links/service";
import { logger } from "@/server/log";
import { rateLimit } from "@/server/security/rate-limit";

export const dynamic = "force-dynamic";

const log = logger("links");

/**
 * Programs that fetch a link without a person tapping it: crawlers, the
 * preview fetchers of chat and social apps, command-line clients, uptime
 * checks. "bot" excludes the Cubot phone brand.
 */
const AUTOMATED_AGENT =
  /(?<!cu)bot\b|crawl|spider|slurp|archiver|facebookexternalhit|facebookcatalog|meta-external|whatsapp|slack-imgproxy|skypeuripreview|pinterest\/0\.|embedly|iframely|vkshare|mediapartners|googleother|google-inspectiontool|google-read-aloud|lighthouse|headlesschrome|preview|monitor|uptime|pingdom|curl\/|wget\/|python-requests|python-urllib|go-http-client|okhttp|axios|node-fetch|undici|java\/|libwww|httpclient/i;

/** One address may add this many clicks a minute; more than that is a script, and scripts must not inflate a contractor's numbers. */
const CLICK_LIMIT = { limit: 60, windowMs: 60_000 };

function isCountable(req: NextRequest): boolean {
  if (req.method !== "GET") return false;
  const userAgent = req.headers.get("user-agent");
  if (!userAgent || AUTOMATED_AGENT.test(userAgent)) return false;
  // Browsers that prefetch or prerender a link say so, and so does Facebook's in-app link prefetching (X-Purpose: preview); nobody has clicked yet.
  const purpose = ["sec-purpose", "purpose", "x-purpose", "x-moz"].map((name) => req.headers.get(name) ?? "").join(" ");
  return !/prefetch|prerender|preview/i.test(purpose);
}

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
}

/**
 * Tracked short link: forwards to the contractor's quote page and counts the
 * click. Unknown codes go to the home page rather than an error, because the
 * person tapping an old or mistyped link did nothing wrong.
 */
async function follow(req: NextRequest, ctx: RouteContext<"/l/[code]">): Promise<Response> {
  const { code } = await ctx.params;
  let resolved: ResolvedLink | null = null;
  try {
    resolved = await lookupLink(code);
  } catch (err) {
    log.error("link lookup failed", { error: rootMessage(err) });
  }
  if (!resolved) return redirect("/");

  const { link, business, post } = resolved;
  if (isCountable(req) && rateLimit("link-click", clientIp(req), CLICK_LIMIT).ok) {
    const userAgent = req.headers.get("user-agent") ?? "";
    const visit = { inApp: inAppBrowser(userAgent), mobile: /Mobi|Android|iPhone|iPad|iPod/i.test(userAgent) };
    afterResponse("link click", () => recordClick(link, visit));
  }
  return redirect(destinationFor(link, business, post));
}

export { follow as GET, follow as HEAD };
