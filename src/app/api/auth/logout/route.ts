import { clearSessionCookie } from "@/server/auth/current";
import { SESSION_COOKIE, deleteSession } from "@/server/auth/session";
import { userRoute } from "@/server/http/route";

export const POST = userRoute({}, async ({ req }) => {
  await deleteSession(req.cookies.get(SESSION_COOKIE)?.value);
  await clearSessionCookie();
  return { redirect: "/login" };
});
