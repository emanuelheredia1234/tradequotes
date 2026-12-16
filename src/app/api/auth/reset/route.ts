import { z } from "zod";
import { homePathFor, resetPassword } from "@/server/auth/accounts";
import { publicRoute } from "@/server/http/route";
import { assertJsonRequest, startSession } from "../_lib/request";

const body = z.strictObject({
  token: z.string({ error: "This reset link is incomplete." }).min(1).max(200),
  password: z.string({ error: "Choose a password." }).max(1000, { error: "That password is too long." }),
});

export const POST = publicRoute({ body, limit: { name: "reset", limit: 10, windowMs: 60 * 60_000 } }, async ({ req, body }) => {
  assertJsonRequest(req);
  const user = await resetPassword(body.token, body.password);
  await startSession(user, req);
  return { redirect: await homePathFor(user) };
});
