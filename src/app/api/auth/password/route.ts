import { z } from "zod";
import { changePassword } from "@/server/auth/accounts";
import { userRoute } from "@/server/http/route";
import { enforceLimit, startSession } from "../_lib/request";

const body = z.strictObject({
  current: z.string({ error: "Enter your current password." }).min(1, { error: "Enter your current password." }).max(1000),
  next: z.string({ error: "Choose a new password." }).max(1000, { error: "That password is too long." }),
});

const WINDOW = { limit: 10, windowMs: 15 * 60_000 };

// The limits slow guessing of the current password from a stolen session. The per-IP one alone
// would not: the address comes from a header a client can vary, so the account is limited too.
export const POST = userRoute({ body, limit: { name: "password", ...WINDOW } }, async ({ req, user, body }) => {
  enforceLimit("password-user", user.id, WINDOW);
  await changePassword(user, body.current, body.next);
  // Every session was just ended; this device stays signed in on a new one.
  await startSession(user, req);
  return { ok: true };
});
