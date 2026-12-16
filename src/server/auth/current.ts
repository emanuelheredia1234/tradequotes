import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { findBusinessForUser } from "../businesses/service";
import { appUrl, isProduction, isReplitWorkspace } from "../env";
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

/**
 * The stored flag only. Being listed in ADMIN_EMAILS is not enough by itself,
 * because anyone can sign up with a listed address that has no account yet;
 * the flag is set when the inbox is proven (see registerUser).
 */
export function isAdmin(user: User): boolean {
  return user.isAdmin;
}

/** The user's business, looked up once per request however many components ask. */
export const businessForUser = cache((userId: string): Promise<Business | null> => findBusinessForUser(userId));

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
