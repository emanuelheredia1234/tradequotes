import { z } from "zod";
import { normalizeEmail, startPasswordReset } from "@/server/auth/accounts";
import { publicRoute } from "@/server/http/route";
import { assertJsonRequest, enforceLimit } from "../_lib/request";

const body = z.strictObject({
  email: z
    .string({ error: "Enter your email address." })
    .trim()
    .pipe(z.email({ error: "Enter a valid email address." })),
});

export const POST = publicRoute({ body, limit: { name: "forgot", limit: 10, windowMs: 60 * 60_000 } }, async ({ req, body }) => {
  assertJsonRequest(req);
  // Caps how many reset emails one inbox can be sent, whoever is asking. Applied to any address, so it reveals nothing.
  enforceLimit("forgot-email", normalizeEmail(body.email), { limit: 3, windowMs: 60 * 60_000 });
  // Not awaited: the reply must take as long for an unknown address as for a registered one.
  startPasswordReset(body.email);
  return { ok: true };
});
