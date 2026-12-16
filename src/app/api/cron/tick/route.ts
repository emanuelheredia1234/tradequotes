import { env } from "@/server/env";
import { forbidden, serviceUnavailable } from "@/server/http/errors";
import { publicRoute } from "@/server/http/route";
import { drainJobs } from "@/server/jobs/queue";
import { safeEqual } from "@/server/security/secret";

export const dynamic = "force-dynamic";
// Long enough to render a video inside one call on hosts that cap request time.
export const maxDuration = 300;

/**
 * Runs due background jobs in this request. Only needed on hosting without an
 * always-on process (the in-process worker covers a Reserved VM): point a
 * scheduler at it every few minutes with `Authorization: Bearer <CRON_SECRET>`.
 */
export const POST = publicRoute({ limit: { name: "cron", limit: 30, windowMs: 60_000 } }, async ({ req }) => {
  const secret = env().CRON_SECRET;
  if (!secret) throw serviceUnavailable("Scheduled runs are not configured. Set CRON_SECRET to enable this endpoint.");
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!safeEqual(given, secret)) throw forbidden();
  const ran = await drainJobs({ maxMs: 240_000 });
  return { ok: true, ran };
});
