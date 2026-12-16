import "server-only";
import { and, eq, gt, lt } from "drizzle-orm";
import { getDb, schema } from "../db/client";
import { newToken } from "@/lib/ids";
import { sha256 } from "../security/secret";
import type { User } from "../db/schema";

export const SESSION_COOKIE = "tq_session";
const SESSION_DAYS = 30;
const DAY_MS = 86_400_000;

/** Creates a session and returns the raw token to put in the cookie. Only its hash is stored. */
export async function createSession(userId: string, userAgent?: string | null): Promise<{ token: string; expiresAt: Date }> {
  const db = await getDb();
  const token = newToken(32);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * DAY_MS);
  await db.insert(schema.sessions).values({
    id: sha256(token),
    userId,
    expiresAt,
    userAgent: userAgent?.slice(0, 300) ?? null,
  });
  await db.update(schema.users).set({ lastLoginAt: new Date() }).where(eq(schema.users.id, userId));
  return { token, expiresAt };
}

/** Looks up the user for a cookie token. Extends the session once a day while it is in use. */
export async function findSessionUser(token: string | undefined | null): Promise<User | null> {
  if (!token || token.length < 20 || token.length > 200) return null;
  const db = await getDb();
  const id = sha256(token);
  const now = new Date();
  const [row] = await db
    .select({ session: schema.sessions, user: schema.users })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.id, id), gt(schema.sessions.expiresAt, now)));
  if (!row) return null;
  if (now.getTime() - row.session.lastSeenAt.getTime() > DAY_MS) {
    await db
      .update(schema.sessions)
      .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_DAYS * DAY_MS) })
      .where(eq(schema.sessions.id, id));
  }
  return row.user;
}

export async function deleteSession(token: string | undefined | null): Promise<void> {
  if (!token) return;
  const db = await getDb();
  await db.delete(schema.sessions).where(eq(schema.sessions.id, sha256(token)));
}

/** Signs the user out everywhere, e.g. after a password change. */
export async function deleteUserSessions(userId: string): Promise<void> {
  const db = await getDb();
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
}

export async function deleteExpiredSessions(): Promise<void> {
  const db = await getDb();
  await db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, new Date()));
}

export const SESSION_MAX_AGE_SECONDS = SESSION_DAYS * 86_400;
