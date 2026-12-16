import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { registerUser, requestPasswordReset, resetTokenUsable } from "@/server/auth/accounts";
import { sha256 } from "@/server/security/secret";
import { ORIGIN, resetState } from "./helpers";

// Unlike the other suites, nothing is mocked here: account emails go through the real templates and outbox.

async function emailsOfKind(kind: string) {
  const db = await getDb();
  return db.select().from(schema.emails).where(eq(schema.emails.kind, kind));
}

beforeEach(async () => {
  await resetState();
  const db = await getDb();
  await db.delete(schema.emails);
});

afterAll(closeDb);

describe("account emails", () => {
  it("queues a welcome email for delivery when an account is created", async () => {
    await registerUser({ name: "Dana Reyes", email: "dana@example.com", password: "correct horse battery" });
    const [welcome, ...others] = await emailsOfKind("welcome");
    expect(others).toHaveLength(0);
    expect(welcome).toMatchObject({ toEmail: "dana@example.com", status: "queued", businessId: null });
    expect(welcome.fromEmail).toMatch(/^TradeQuotes </);
    expect(welcome.text).toContain(`${ORIGIN}/app`);

    const db = await getDb();
    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.type, "email.send"));
    expect(jobs.map((j) => j.payload)).toEqual([{ emailId: welcome.id }]);
  });

  it("emails a working reset link and keeps only its hash in the reset table", async () => {
    await registerUser({ name: "Dana Reyes", email: "dana@example.com", password: "correct horse battery" });
    await requestPasswordReset("dana@example.com");

    const [email] = await emailsOfKind("password_reset");
    expect(email.toEmail).toBe("dana@example.com");
    const link = email.text.match(new RegExp(`${ORIGIN}/reset-password/([\\w-]+)`));
    expect(link).not.toBeNull();
    const token = link![1];
    expect(email.html).toContain(`/reset-password/${token}`);
    expect(await resetTokenUsable(token)).toBe(true);

    const db = await getDb();
    const resets = await db.select().from(schema.passwordResets);
    expect(resets.map((r) => r.tokenHash)).toEqual([sha256(token)]);
  });

  it("sends nothing when a reset is requested for an address without an account", async () => {
    await requestPasswordReset("nobody@example.com");
    expect(await emailsOfKind("password_reset")).toHaveLength(0);
  });
});
