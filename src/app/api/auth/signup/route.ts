import { z } from "zod";
import { registerUser } from "@/server/auth/accounts";
import { publicRoute } from "@/server/http/route";
import { assertJsonRequest, startSession } from "../_lib/request";

// Only shapes and sizes here. registerUser judges every field and reports all
// problems at once; a rule repeated here would answer alone and hide the others.
const body = z.strictObject({
  name: z.string({ error: "Enter your name." }).max(1000, { error: "Use 80 characters or fewer." }),
  email: z.string({ error: "Enter your email address." }).max(320, { error: "Enter a valid email address." }),
  password: z.string({ error: "Choose a password." }).max(1000, { error: "That password is too long." }),
});

export const POST = publicRoute({ body, limit: { name: "signup", limit: 10, windowMs: 60 * 60_000 } }, async ({ req, body }) => {
  assertJsonRequest(req);
  const user = await registerUser(body);
  await startSession(user, req);
  return { redirect: "/app/setup" };
});
