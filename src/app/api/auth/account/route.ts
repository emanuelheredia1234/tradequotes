import { z } from "zod";
import { updateUserName } from "@/server/auth/accounts";
import { userRoute } from "@/server/http/route";

const body = z.strictObject({
  name: z.string({ error: "Enter your name." }).trim().min(1, { error: "Enter your name." }).max(80, { error: "Use 80 characters or fewer." }),
});

export const PATCH = userRoute({ body }, async ({ user, body }) => {
  const updated = await updateUserName(user, body.name);
  return { name: updated.name };
});
