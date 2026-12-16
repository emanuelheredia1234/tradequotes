import "server-only";
import type { NextRequest } from "next/server";
import { setSessionCookie } from "@/server/auth/current";
import { SESSION_COOKIE, createSession, deleteSession } from "@/server/auth/session";
import { forbidden, tooManyRequests } from "@/server/http/errors";
import { rateLimit, type RateLimitRule } from "@/server/security/rate-limit";
import type { User } from "@/server/db/schema";

/**
 * The sign-in endpoints are public routes, which skip the same-origin check,
 * yet they set the session cookie. Requiring a JSON content type closes the
 * gap: a form on another site can only post urlencoded, multipart or plain
 * text without a CORS preflight, so it cannot sign a visitor into an account
 * of the attacker's choosing.
 */
export function assertJsonRequest(req: NextRequest): void {
  const type = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw forbidden("This request must be sent as JSON.");
}

/** A second rate limit keyed by something other than the caller's IP (an email address, a user id). */
export function enforceLimit(name: string, key: string, rule: RateLimitRule): void {
  const result = rateLimit(name, key, rule);
  if (!result.ok) throw tooManyRequests(result.retryAfterSeconds);
}

/** Signs this browser in as `user`, replacing whatever session its cookie pointed at. */
export async function startSession(user: User, req: NextRequest): Promise<void> {
  await deleteSession(req.cookies.get(SESSION_COOKIE)?.value);
  const { token } = await createSession(user.id, req.headers.get("user-agent"));
  await setSessionCookie(token);
}
