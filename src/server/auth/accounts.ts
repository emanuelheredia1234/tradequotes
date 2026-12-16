import "server-only";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db/client";
import { adminEmails, appUrl, env } from "../env";
import { badRequest, forbidden } from "../http/errors";
import { errorMessage, logger } from "../log";
import { sha256 } from "../security/secret";
import { queueEmail } from "../email/send";
import { renderEmail } from "../email/render";
import { APP_NAME } from "@/lib/defaults";
import { newId, newToken } from "@/lib/ids";
import { findBusinessForUser } from "../businesses/service";
import { hashPassword, passwordProblem, verifyPassword } from "./password";
import type { User } from "../db/schema";
import type { RenderedEmail } from "../email/types";

const log = logger("auth");

export const RESET_TOKEN_MINUTES = 60;
const NAME_MAX = 80;
const emailFormat = z.email();
const EMAIL_MAX = 254;

/** One wording for every way a reset link can be unusable, so the response says nothing about why. */
const RESET_LINK_INVALID = "This reset link is invalid or has expired. Request a new one.";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string }; message?: string } | null;
  return (e?.code ?? e?.cause?.code) === "23505" || /duplicate key|unique constraint/i.test(e?.message ?? "");
}

const emailTaken = () => badRequest("Please check the highlighted fields.", { email: "An account with this email already exists. Sign in instead." });

async function anyUserExists(): Promise<boolean> {
  const db = await getDb();
  const [row] = await db.select({ id: schema.users.id }).from(schema.users).limit(1);
  return Boolean(row);
}

const signupsClosed = () => env().ALLOW_SIGNUP === "false";

/**
 * Whether the sign-up form should be offered. A closed instance still lets
 * its operator in: the first account can always be created.
 */
export async function signupOpen(): Promise<boolean> {
  return !signupsClosed() || !(await anyUserExists());
}

export interface Registration {
  name: string;
  email: string;
  password: string;
}

/**
 * Creates a contractor account. The first account on a fresh instance is a
 * platform admin. An address listed in ADMIN_EMAILS is not made one here:
 * sign-up does not prove that whoever types an address owns it, and the
 * first person to register a listed address would otherwise get every
 * business's private files. It becomes an admin once it has used a reset
 * link sent to that inbox (see resetPassword).
 */
export async function registerUser(input: Registration): Promise<User> {
  const name = input.name.trim().replace(/\s+/g, " ");
  const email = normalizeEmail(input.email);

  const fields: Record<string, string> = {};
  if (!name) fields.name = "Enter your name.";
  else if (name.length > NAME_MAX) fields.name = `Use ${NAME_MAX} characters or fewer.`;
  if (!emailFormat.safeParse(email).success || email.length > EMAIL_MAX) fields.email = "Enter a valid email address.";
  const problem = passwordProblem(input.password);
  if (problem) fields.password = problem;
  if (Object.keys(fields).length) throw badRequest("Please check the highlighted fields.", fields);

  const db = await getDb();
  const isFirstUser = !(await anyUserExists());
  if (!isFirstUser && signupsClosed()) throw forbidden("Sign-ups are closed on this site.");

  const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email));
  if (existing) throw emailTaken();

  const passwordHash = await hashPassword(input.password);
  let user: User;
  try {
    [user] = await db
      .insert(schema.users)
      .values({ id: newId("usr"), email, name, passwordHash, isAdmin: isFirstUser })
      .returning();
  } catch (err) {
    // Two sign-ups for one address raced past the check above.
    if (isUniqueViolation(err)) throw emailTaken();
    throw err;
  }

  await sendAccountEmail(user, "welcome", () => renderEmail("welcome", { name: user.name, dashboardUrl: `${appUrl()}/app` }));
  return user;
}

// Compared against when the email is unknown, so both outcomes cost one scrypt run.
let decoyHash: Promise<string> | null = null;

/**
 * Checks an email and password. Returns null for an unknown email and for a
 * wrong password alike, after the same amount of hashing work, so neither the
 * result nor its timing shows whether an account exists.
 */
export async function authenticate(email: string, password: string): Promise<User | null> {
  const db = await getDb();
  const [user] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, normalizeEmail(email)));
  decoyHash ??= hashPassword(newToken(24));
  const matches = await verifyPassword(password, user?.passwordHash ?? (await decoyHash));
  return user && matches ? user : null;
}

/**
 * Starts `requestPasswordReset` without waiting for it. Looking up the
 * account, storing the link and queueing the email take measurably longer
 * than finding no account, so a response that waited for them would show
 * by its timing which addresses are registered. Failures are logged.
 */
export function startPasswordReset(email: string): void {
  requestPasswordReset(email).catch((err: unknown) => log.error(`password reset request failed: ${errorMessage(err)}`));
}

/**
 * Emails a reset link when the address has an account. Resolves either way:
 * the caller must not be able to tell the two cases apart.
 */
export async function requestPasswordReset(email: string): Promise<void> {
  const db = await getDb();
  const [user] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, normalizeEmail(email)));
  if (!user) return;

  const token = newToken(32);
  await db.transaction(async (tx) => {
    // Only the newest link works, so an older email found later cannot be used.
    await tx.delete(schema.passwordResets).where(eq(schema.passwordResets.userId, user.id));
    await tx.insert(schema.passwordResets).values({
      tokenHash: sha256(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + RESET_TOKEN_MINUTES * 60_000),
    });
  });
  await sendAccountEmail(user, "password_reset", () =>
    renderEmail("password_reset", { resetUrl: `${appUrl()}/reset-password/${token}`, expiresMinutes: RESET_TOKEN_MINUTES }),
  );
}

function plausibleResetToken(token: string): boolean {
  return token.length >= 20 && token.length <= 200;
}

/** Whether a reset link can still be used. Lets the page say so before the user types a new password. */
export async function resetTokenUsable(token: string): Promise<boolean> {
  if (!plausibleResetToken(token)) return false;
  const db = await getDb();
  const [row] = await db
    .select({ userId: schema.passwordResets.userId })
    .from(schema.passwordResets)
    .where(and(eq(schema.passwordResets.tokenHash, sha256(token)), isNull(schema.passwordResets.usedAt), gt(schema.passwordResets.expiresAt, new Date())));
  return Boolean(row);
}

/**
 * Sets a new password from a reset link. The link works once; every existing
 * session is ended, so whoever knew the old password is signed out. The caller
 * starts a fresh session for the returned user.
 */
export async function resetPassword(token: string, newPassword: string): Promise<User> {
  if (!plausibleResetToken(token)) throw badRequest(RESET_LINK_INVALID);
  // Checked before the link is spent, so a rejected password can be corrected on the same link.
  const problem = passwordProblem(newPassword);
  if (problem) throw badRequest("Please check the highlighted fields.", { password: problem });

  const passwordHash = await hashPassword(newPassword);
  const db = await getDb();
  return db.transaction(async (tx) => {
    const now = new Date();
    // Claiming the row in one statement means two requests with the same link cannot both win.
    const [claimed] = await tx
      .update(schema.passwordResets)
      .set({ usedAt: now })
      .where(and(eq(schema.passwordResets.tokenHash, sha256(token)), isNull(schema.passwordResets.usedAt), gt(schema.passwordResets.expiresAt, now)))
      .returning({ userId: schema.passwordResets.userId });
    if (!claimed) throw badRequest(RESET_LINK_INVALID);
    const [owner] = await tx.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, claimed.userId));
    if (!owner) throw badRequest(RESET_LINK_INVALID);
    // Using a link that was emailed to the address proves the inbox, which is what ADMIN_EMAILS is about.
    const promote = adminEmails().includes(owner.email) ? { isAdmin: true } : {};
    const [user] = await tx
      .update(schema.users)
      .set({ passwordHash, ...promote })
      .where(eq(schema.users.id, claimed.userId))
      .returning();
    if (!user) throw badRequest(RESET_LINK_INVALID);
    await tx.delete(schema.sessions).where(eq(schema.sessions.userId, user.id));
    return user;
  });
}

/**
 * Changes the password of a signed-in user and ends every session, including
 * the current one. The caller starts a fresh session for this device.
 */
export async function changePassword(user: User, current: string, next: string): Promise<void> {
  if (!(await verifyPassword(current, user.passwordHash))) {
    throw badRequest("Please check the highlighted fields.", { current: "That is not your current password." });
  }
  const problem = passwordProblem(next);
  if (problem) throw badRequest("Please check the highlighted fields.", { next: problem });

  const passwordHash = await hashPassword(next);
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.update(schema.users).set({ passwordHash }).where(eq(schema.users.id, user.id));
    await tx.delete(schema.sessions).where(eq(schema.sessions.userId, user.id));
    // A reset link requested before the change must not undo it.
    await tx.delete(schema.passwordResets).where(eq(schema.passwordResets.userId, user.id));
  });
}

export async function updateUserName(user: User, name: string): Promise<User> {
  const clean = name.trim().replace(/\s+/g, " ").slice(0, NAME_MAX);
  if (!clean) throw badRequest("Please check the highlighted fields.", { name: "Enter your name." });
  const db = await getDb();
  const [updated] = await db.update(schema.users).set({ name: clean }).where(eq(schema.users.id, user.id)).returning();
  return updated ?? user;
}

/** Where a user lands after signing in: the dashboard, or first-run setup until they have a business. */
export async function homePathFor(user: User): Promise<"/app" | "/app/setup"> {
  return (await findBusinessForUser(user.id)) ? "/app" : "/app/setup";
}

/**
 * Returns `next` when it is a path inside the dashboard, otherwise null.
 * An allow-list rather than a block-list: single-slash segments of plain URL
 * characters under /app, plus an optional query. Absolute URLs, `//host`,
 * backslashes and control characters cannot match, and neither can the
 * sign-in pages, so a crafted link can never bounce a user off the site.
 * Dot segments are refused too, plain or percent-encoded: browsers resolve
 * `/app/../login` and `/app/%2e%2e/login` to a path outside the dashboard.
 */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || next.length > 500) return null;
  if (!/^\/app(?:\/[\w.~%-]+)*\/?(?:\?[\w.~%=&+-]*)?$/.test(next)) return null;
  const segments = next.split("?")[0].split("/");
  return segments.some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment)) ? null : next;
}

/**
 * Account emails are a courtesy on top of an action that already succeeded
 * (or, for resets, must look as if it did), so a mail failure is logged and
 * swallowed rather than turned into an error the caller could observe.
 */
async function sendAccountEmail(user: User, kind: "welcome" | "password_reset", render: () => RenderedEmail): Promise<void> {
  try {
    await queueEmail({ kind, to: user.email, fromName: APP_NAME, replyTo: null, rendered: render() });
  } catch (err) {
    log.error(`could not queue ${kind} email: ${errorMessage(err)}`, { userId: user.id });
  }
}
