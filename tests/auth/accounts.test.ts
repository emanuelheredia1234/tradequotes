import "./mocks";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import {
  authenticate,
  changePassword,
  registerUser,
  requestPasswordReset,
  resetPassword,
  resetTokenUsable,
  safeNextPath,
  updateUserName,
} from "@/server/auth/accounts";
import * as passwords from "@/server/auth/password";
import { isAdmin } from "@/server/auth/current";
import { createSession, findSessionUser } from "@/server/auth/session";
import { sha256 } from "@/server/security/secret";
import { HttpError } from "@/server/http/errors";
import { lastResetToken, outbox, resetState, setEnv } from "./helpers";

const PASSWORD = "correct horse battery";

async function rejection(promise: Promise<unknown>): Promise<HttpError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof HttpError)) throw new Error("Expected the call to be rejected with an HttpError.");
  return err;
}

beforeEach(resetState);

afterAll(async () => {
  vi.restoreAllMocks();
  await closeDb();
});

describe("registerUser", () => {
  it("stores a trimmed, lower-cased email and a hash instead of the password", async () => {
    const user = await registerUser({ name: "  Dana   Reyes ", email: "  Dana@Example.COM ", password: PASSWORD });
    expect(user.email).toBe("dana@example.com");
    expect(user.name).toBe("Dana Reyes");
    expect(user.passwordHash).not.toContain(PASSWORD);
    expect(await passwords.verifyPassword(PASSWORD, user.passwordHash)).toBe(true);
  });

  it("makes the first account an admin and later accounts ordinary users", async () => {
    const first = await registerUser({ name: "First", email: "first@example.com", password: PASSWORD });
    const second = await registerUser({ name: "Second", email: "second@example.com", password: PASSWORD });
    expect(first.isAdmin).toBe(true);
    expect(second.isAdmin).toBe(false);
  });

  it("does not make an ADMIN_EMAILS address an admin at sign-up, which proves nothing about the inbox", async () => {
    await registerUser({ name: "First", email: "first@example.com", password: PASSWORD });
    setEnv({ ADMIN_EMAILS: "ops@example.com, Boss@Example.com" });
    const boss = await registerUser({ name: "Boss", email: "boss@example.com", password: PASSWORD });
    expect(boss.isAdmin).toBe(false);
    expect(isAdmin(boss)).toBe(false);
  });

  it("makes an ADMIN_EMAILS address an admin once it has used a reset link sent there, whatever the letter case", async () => {
    await registerUser({ name: "First", email: "first@example.com", password: PASSWORD });
    setEnv({ ADMIN_EMAILS: "ops@example.com, Boss@Example.com" });
    await registerUser({ name: "Boss", email: "boss@example.com", password: PASSWORD });
    await registerUser({ name: "Other", email: "other@example.com", password: PASSWORD });

    await requestPasswordReset("boss@example.com");
    const boss = await resetPassword(lastResetToken(), "another-good-password");
    await requestPasswordReset("other@example.com");
    const other = await resetPassword(lastResetToken(), "another-good-password");
    expect(isAdmin(boss)).toBe(true);
    expect(isAdmin(other)).toBe(false);
  });

  it("rejects an email that is already registered, ignoring case, with an error on the email field", async () => {
    await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    const err = await rejection(registerUser({ name: "Imposter", email: "DANA@example.com", password: PASSWORD }));
    expect(err.status).toBe(400);
    expect(err.fields?.email).toMatch(/already exists/i);
    const db = await getDb();
    expect(await db.select().from(schema.users)).toHaveLength(1);
  });

  it.each([
    ["short", /at least 8/i],
    ["aaaaaaaaaa", /less common/i],
    ["Password1", /less common/i],
  ])("rejects the weak password %j with an error on the password field", async (password, message) => {
    const err = await rejection(registerUser({ name: "Dana", email: "dana@example.com", password }));
    expect(err.fields?.password).toMatch(message);
    const db = await getDb();
    expect(await db.select().from(schema.users)).toHaveLength(0);
  });

  it("reports every invalid field at once", async () => {
    const err = await rejection(registerUser({ name: "   ", email: "not-an-email", password: "short" }));
    expect(Object.keys(err.fields ?? {}).sort()).toEqual(["email", "name", "password"]);
  });

  it("with ALLOW_SIGNUP=false still lets the first account in, then refuses everyone else", async () => {
    setEnv({ ALLOW_SIGNUP: "false" });
    const owner = await registerUser({ name: "Owner", email: "owner@example.com", password: PASSWORD });
    expect(owner.isAdmin).toBe(true);
    const err = await rejection(registerUser({ name: "Late", email: "late@example.com", password: PASSWORD }));
    expect(err.status).toBe(403);
    const db = await getDb();
    expect(await db.select().from(schema.users)).toHaveLength(1);
  });

  it("queues a welcome email to the new address", async () => {
    await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    expect(outbox.map((e) => [e.kind, e.to])).toEqual([["welcome", "dana@example.com"]]);
  });
});

describe("authenticate", () => {
  it("returns the user for the right password, whatever the case of the email", async () => {
    const user = await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    expect((await authenticate(" DANA@example.com ", PASSWORD))?.id).toBe(user.id);
  });

  it("returns null for a wrong password and for an unknown email", async () => {
    await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    expect(await authenticate("dana@example.com", PASSWORD + "x")).toBeNull();
    expect(await authenticate("nobody@example.com", PASSWORD)).toBeNull();
  });

  it("does the same hashing work for an unknown email as for a known one", async () => {
    await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    // Warm the decoy hash so only the comparisons are counted.
    await authenticate("warmup@example.com", PASSWORD);
    const verify = vi.spyOn(passwords, "verifyPassword");
    await authenticate("dana@example.com", "wrong password");
    await authenticate("nobody@example.com", "wrong password");
    expect(verify).toHaveBeenCalledTimes(2);
    const hashes = verify.mock.calls.map((c) => c[1]);
    expect(hashes.every((h) => h.startsWith("scrypt:32768:8:1:"))).toBe(true);
    verify.mockRestore();
  });
});

describe("password reset", () => {
  it("resolves without sending anything for an unknown email", async () => {
    await expect(requestPasswordReset("nobody@example.com")).resolves.toBeUndefined();
    expect(outbox).toHaveLength(0);
    const db = await getDb();
    expect(await db.select().from(schema.passwordResets)).toHaveLength(0);
  });

  it("emails a link and stores only the SHA-256 of its token, valid for 60 minutes", async () => {
    const user = await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    const before = Date.now();
    await requestPasswordReset("Dana@Example.com");
    const token = lastResetToken();

    const db = await getDb();
    const rows = await db.select().from(schema.passwordResets);
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).toBe(sha256(token));
    expect(rows[0].tokenHash).not.toBe(token);
    expect(rows[0].userId).toBe(user.id);
    const minutes = (rows[0].expiresAt.getTime() - before) / 60_000;
    expect(minutes).toBeGreaterThan(59.9);
    expect(minutes).toBeLessThan(60.1);
    expect(await resetTokenUsable(token)).toBe(true);
  });

  it("sets the new password, works once, and signs the user out everywhere", async () => {
    const user = await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    const phone = await createSession(user.id);
    const laptop = await createSession(user.id);
    await requestPasswordReset(user.email);
    const token = lastResetToken();

    const updated = await resetPassword(token, "a brand new secret");
    expect(updated.id).toBe(user.id);
    expect(await authenticate(user.email, "a brand new secret")).not.toBeNull();
    expect(await authenticate(user.email, PASSWORD)).toBeNull();
    expect(await findSessionUser(phone.token)).toBeNull();
    expect(await findSessionUser(laptop.token)).toBeNull();

    expect(await resetTokenUsable(token)).toBe(false);
    const again = await rejection(resetPassword(token, "yet another secret"));
    expect(again.message).toMatch(/invalid or has expired/i);
    expect(await authenticate(user.email, "a brand new secret")).not.toBeNull();
  });

  it("refuses an expired link", async () => {
    const user = await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    await requestPasswordReset(user.email);
    const token = lastResetToken();
    const db = await getDb();
    await db
      .update(schema.passwordResets)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.passwordResets.userId, user.id));

    expect(await resetTokenUsable(token)).toBe(false);
    const err = await rejection(resetPassword(token, "a brand new secret"));
    expect(err.message).toMatch(/invalid or has expired/i);
    expect(await authenticate(user.email, PASSWORD)).not.toBeNull();
  });

  it("refuses a tampered or made-up token and leaves the real one usable", async () => {
    const user = await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    await requestPasswordReset(user.email);
    const token = lastResetToken();
    const tampered = (token[0] === "A" ? "B" : "A") + token.slice(1);

    for (const bad of [tampered, token + "x", token.slice(0, -1), "", "short", sha256(token)]) {
      expect(await resetTokenUsable(bad)).toBe(false);
      const err = await rejection(resetPassword(bad, "a brand new secret"));
      expect(err.message).toMatch(/invalid or has expired/i);
    }
    expect(await authenticate(user.email, PASSWORD)).not.toBeNull();
    expect(await resetTokenUsable(token)).toBe(true);
  });

  it("does not spend the link when the new password is rejected", async () => {
    const user = await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    await requestPasswordReset(user.email);
    const token = lastResetToken();
    const err = await rejection(resetPassword(token, "short"));
    expect(err.fields?.password).toMatch(/at least 8/i);
    expect(await resetTokenUsable(token)).toBe(true);
  });

  it("keeps only the newest link valid", async () => {
    const user = await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    await requestPasswordReset(user.email);
    const older = lastResetToken();
    await requestPasswordReset(user.email);
    const newer = lastResetToken();
    expect(newer).not.toBe(older);
    expect(await resetTokenUsable(older)).toBe(false);
    expect(await resetTokenUsable(newer)).toBe(true);
  });
});

describe("changePassword", () => {
  it("requires the current password", async () => {
    const user = await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    const err = await rejection(changePassword(user, "not my password", "a brand new secret"));
    expect(err.fields?.current).toBeTruthy();
    expect(await authenticate(user.email, PASSWORD)).not.toBeNull();
  });

  it("applies the password rules to the new password", async () => {
    const user = await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    const err = await rejection(changePassword(user, PASSWORD, "short"));
    expect(err.fields?.next).toMatch(/at least 8/i);
  });

  it("changes the password, ends every session and cancels pending reset links", async () => {
    const user = await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    const session = await createSession(user.id);
    await requestPasswordReset(user.email);
    const token = lastResetToken();

    await changePassword(user, PASSWORD, "a brand new secret");
    expect(await authenticate(user.email, "a brand new secret")).not.toBeNull();
    expect(await authenticate(user.email, PASSWORD)).toBeNull();
    expect(await findSessionUser(session.token)).toBeNull();
    expect(await resetTokenUsable(token)).toBe(false);
  });
});

describe("updateUserName", () => {
  it("saves a tidied name and refuses an empty one", async () => {
    const user = await registerUser({ name: "Dana", email: "dana@example.com", password: PASSWORD });
    expect((await updateUserName(user, "  Dana   R. Reyes ")).name).toBe("Dana R. Reyes");
    const err = await rejection(updateUserName(user, "   "));
    expect(err.fields?.name).toBeTruthy();
  });
});

describe("safeNextPath", () => {
  it.each(["/app", "/app/", "/app/leads", "/app/leads/led_4Fq2", "/app/jobs?view=week&day=2027-01-05", "/app/settings/account"])("keeps the dashboard path %s", (path) => {
    expect(safeNextPath(path)).toBe(path);
  });

  it.each([
    "https://evil.example/app",
    "//evil.example/app",
    "/\\evil.example",
    "/app//evil.example",
    "/app/\\evil.example",
    "/app/leads?to=https://evil.example",
    "/application",
    "/login",
    "/",
    "app/leads",
    "javascript:alert(1)",
    "/app/leads\n/x",
    "/app/" + "a".repeat(600),
    "",
    null,
    undefined,
  ])("drops %j", (path) => {
    expect(safeNextPath(path)).toBeNull();
  });
});
