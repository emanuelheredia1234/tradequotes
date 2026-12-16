import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { getDb, schema } from "../db/client";
import { adminEmails, appUrl, isProduction, isReplitWorkspace } from "../env";
import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, findSessionUser } from "./session";
import type { Business, User } from "../db/schema";

/**
 * Cookie attributes. The Replit workspace shows the app inside a cross-site
 * iframe, where browsers only send cookies marked SameSite=None; everywhere
 * else Lax is used.
 */
function cookieOptions() {
  const secure = isProduction() || appUrl().startsWith("https://");
  const iframePreview = isReplitWorkspace();
  return {
    httpOnly: true,
    secure: secure || iframePreview,
    sameSite: iframePreview ? ("none" as const) : ("lax" as const),
    path: "/",
  };
}

export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, { ...cookieOptions(), maxAge: SESSION_MAX_AGE_SECONDS });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, "", { ...cookieOptions(), maxAge: 0 });
}

export async function sessionToken(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

/** Signed-in user for this request, or null. Deduplicated within one render. */
export const currentUser = cache(async (): Promise<User | null> => {
  return findSessionUser(await sessionToken());
});

export function isAdmin(user: User): boolean {
  return user.isAdmin || adminEmails().includes(user.email);
}

export const businessForUser = cache(async (userId: string): Promise<Business | null> => {
  const db = await getDb();
  const [biz] = await db
    .select()
    .from(schema.businesses)
    .where(eq(schema.businesses.ownerUserId, userId))
    .orderBy(asc(schema.businesses.createdAt))
    .limit(1);
  return biz ?? null;
});

/** For pages: the signed-in user, or a redirect to the login screen. */
export async function requireUser(next?: string): Promise<User> {
  const user = await currentUser();
  if (!user) redirect(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
  return user;
}

/** For dashboard pages: user plus their business, redirecting to sign-in or setup as needed. */
export async function requireBusiness(next?: string): Promise<{ user: User; business: Business }> {
  const user = await requireUser(next);
  const business = await businessForUser(user.id);
  if (!business) redirect("/app/setup");
  return { user, business };
}
