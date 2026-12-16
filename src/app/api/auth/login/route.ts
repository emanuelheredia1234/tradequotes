import { z } from "zod";
import { authenticate, homePathFor, normalizeEmail, safeNextPath } from "@/server/auth/accounts";
import { unauthorized } from "@/server/http/errors";
import { publicRoute } from "@/server/http/route";
import { assertJsonRequest, enforceLimit, startSession } from "../_lib/request";

const WINDOW = { limit: 10, windowMs: 15 * 60_000 };

const body = z.strictObject({
  email: z.string({ error: "Enter your email address." }).trim().min(1, { error: "Enter your email address." }).max(254),
  password: z.string({ error: "Enter your password." }).min(1, { error: "Enter your password." }).max(1000),
  /** Page the visitor was sent to sign in from. Only paths inside the dashboard are honoured. */
  next: z.string().max(500).nullish(),
});

export const POST = publicRoute({ body, limit: { name: "login", ...WINDOW } }, async ({ req, body }) => {
  assertJsonRequest(req);
  // Guessing one account's password from many addresses is limited separately from one address trying many accounts.
  enforceLimit("login-email", normalizeEmail(body.email), WINDOW);
  const user = await authenticate(body.email, body.password);
  // One message for an unknown email and a wrong password: the response must not confirm that an account exists.
  if (!user) throw unauthorized("That email and password do not match. Check both and try again.");
  await startSession(user, req);
  const home = await homePathFor(user);
  return { redirect: home === "/app" ? (safeNextPath(body.next) ?? home) : home };
});
