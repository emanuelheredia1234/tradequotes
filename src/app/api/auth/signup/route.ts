import { z } from "zod";
import { registerUser } from "@/server/auth/accounts";
import { publicRoute } from "@/server/http/route";
import { assertJsonRequest, startSession } from "../_lib/request";

const body = z.strictObject({
  name: z.string({ error: "Enter your name." }).trim().min(1, { error: "Enter your name." }).max(80, { error: "Use 80 characters or fewer." }),
  email: z
    .string({ error: "Enter your email address." })
    .trim()
    .pipe(z.email({ error: "Enter a valid email address." })),
  // Strength is judged by registerUser so every way of setting a password applies the same rule.
  password: z.string({ error: "Choose a password." }).max(1000, { error: "That password is too long." }),
});

export const POST = publicRoute({ body, limit: { name: "signup", limit: 10, windowMs: 60 * 60_000 } }, async ({ req, body }) => {
  assertJsonRequest(req);
  const user = await registerUser(body);
  await startSession(user, req);
  return { redirect: "/app/setup" };
});
