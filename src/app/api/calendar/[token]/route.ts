import { publicRoute } from "@/server/http/route";
import { notFound, tooManyRequests } from "@/server/http/errors";
import { rateLimit } from "@/server/security/rate-limit";
import { calendarFeedForToken } from "@/server/booking/dashboard";

export const dynamic = "force-dynamic";

/** One subscribed calendar refreshes a few times an hour; this is plenty for several devices on one address. */
const PER_ADDRESS = { limit: 30, windowMs: 60_000 };

/**
 * The private calendar feed a contractor subscribes to. The secret address is
 * the only key, so a reset address answers exactly like one never issued.
 * Calendar apps poll on their own schedule; five minutes of caching in their
 * client keeps a busy phone from refetching on every open.
 *
 * Google and Microsoft fetch every subscribed calendar from a small pool of
 * shared servers, so a tight per-IP limit would cut off contractors who did
 * nothing wrong. The per-IP limit is therefore loose (it only blunts address
 * guessing, which a 24-byte token makes hopeless anyway) and the real limit
 * is per address.
 */
export const GET = publicRoute<undefined, undefined, { token: string }>({ limit: { name: "calendar-feed", limit: 600, windowMs: 60_000 } }, async ({ params }) => {
  const limited = rateLimit("calendar-feed-address", params.token.replace(/\.ics$/i, ""), PER_ADDRESS);
  if (!limited.ok) throw tooManyRequests(limited.retryAfterSeconds);
  const feed = await calendarFeedForToken(params.token);
  if (feed === null) throw notFound();
  return new Response(feed, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="appointments.ics"',
      "Cache-Control": "private, max-age=300",
      "X-Robots-Tag": "noindex",
    },
  });
});
