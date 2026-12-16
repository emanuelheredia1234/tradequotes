import "./mocks";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getDb, schema } from "@/server/db/client";
import { POST as signup } from "@/app/api/auth/signup/route";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { POST as forgot } from "@/app/api/auth/forgot/route";
import { POST as reset } from "@/app/api/auth/reset/route";
import { POST as password } from "@/app/api/auth/password/route";
import { PATCH as account } from "@/app/api/auth/account/route";
import { registerUser } from "@/server/auth/accounts";
import { createSession, findSessionUser } from "@/server/auth/session";
import { createBusiness } from "@/server/businesses/service";
import { sha256 } from "@/server/security/secret";
import { call, cookieJar, nextResetToken, outbox, resetState, setEnv } from "./helpers";

const PASSWORD = "correct horse battery";
const DANA = { name: "Dana Reyes", email: "dana@example.com", password: PASSWORD };

/** The session cookie most recently written, which must belong to a live session. */
async function signedInAs(): Promise<string | null> {
  const cookie = cookieJar.last();
  if (!cookie || cookie.name !== "tq_session" || !cookie.value) return null;
  return (await findSessionUser(cookie.value))?.email ?? null;
}

beforeEach(resetState);
afterAll(closeDb);

describe("POST /api/auth/signup", () => {
  it("creates the account, signs it in and sends it to setup", async () => {
    const res = await call(signup, "/api/auth/signup", { ...DANA, email: " Dana@Example.com " });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ redirect: "/app/setup" });
    expect(await signedInAs()).toBe("dana@example.com");
  });

  it("returns field errors and creates nothing for bad input", async () => {
    const res = await call(signup, "/api/auth/signup", { name: "", email: "nope", password: "short" });
    expect(res.status).toBe(400);
    expect(Object.keys(res.error?.fields ?? {}).sort()).toEqual(["email", "name", "password"]);
    const weak = await call(signup, "/api/auth/signup", { ...DANA, password: "short" });
    expect(weak.error?.fields?.password).toMatch(/at least 8/i);
    expect(cookieJar.writes).toHaveLength(0);
    const db = await getDb();
    expect(await db.select().from(schema.users)).toHaveLength(0);
  });

  it("rejects a duplicate email with a field error and does not sign anyone in", async () => {
    await call(signup, "/api/auth/signup", DANA);
    cookieJar.writes.length = 0;
    const res = await call(signup, "/api/auth/signup", { ...DANA, name: "Someone Else" });
    expect(res.status).toBe(400);
    expect(res.error?.fields?.email).toMatch(/already exists/i);
    expect(cookieJar.writes).toHaveLength(0);
  });

  it("is closed by ALLOW_SIGNUP=false once the first account exists", async () => {
    setEnv({ ALLOW_SIGNUP: "false" });
    expect((await call(signup, "/api/auth/signup", DANA)).status).toBe(200);
    const res = await call(signup, "/api/auth/signup", { ...DANA, email: "late@example.com" });
    expect(res.status).toBe(403);
    expect(res.error?.message).toMatch(/closed/i);
  });

  it("allows 10 attempts an hour from one address", async () => {
    for (let i = 0; i < 10; i++) {
      const res = await call(signup, "/api/auth/signup", { name: "", email: "x", password: "" }, { ip: "198.51.100.1" });
      expect(res.status).toBe(400);
    }
    const blocked = await call(signup, "/api/auth/signup", DANA, { ip: "198.51.100.1" });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await call(signup, "/api/auth/signup", DANA, { ip: "198.51.100.2" })).status).toBe(200);
  });

  it("refuses a request that is not JSON, which is all a form on another site can send", async () => {
    const res = await call(signup, "/api/auth/signup", DANA, { headers: { "content-type": "text/plain", origin: "https://evil.example" } });
    expect(res.status).toBe(403);
    const db = await getDb();
    expect(await db.select().from(schema.users)).toHaveLength(0);
  });
});

describe("POST /api/auth/login", () => {
  it("signs in and sends a user without a business to setup", async () => {
    await registerUser(DANA);
    const res = await call(login, "/api/auth/login", { email: "DANA@example.com ", password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ redirect: "/app/setup" });
    expect(await signedInAs()).toBe("dana@example.com");
  });

  it("sends a user with a business to the dashboard", async () => {
    const user = await registerUser(DANA);
    await createBusiness(user, { name: "Reyes Roofing" });
    const res = await call(login, "/api/auth/login", { email: DANA.email, password: PASSWORD });
    expect(res.data).toEqual({ redirect: "/app" });
  });

  it("answers an unknown email and a wrong password identically, without a cookie", async () => {
    await registerUser(DANA);
    const wrongPassword = await call(login, "/api/auth/login", { email: DANA.email, password: "not the password" }, { ip: "198.51.100.10" });
    const unknownEmail = await call(login, "/api/auth/login", { email: "nobody@example.com", password: "not the password" }, { ip: "198.51.100.11" });
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(wrongPassword.status);
    expect(unknownEmail.data).toEqual(wrongPassword.data);
    expect(cookieJar.writes).toHaveLength(0);
  });

  it("sets an HttpOnly, SameSite=Lax, 30-day cookie holding a token whose hash is the session id", async () => {
    await registerUser(DANA);
    await call(login, "/api/auth/login", { email: DANA.email, password: PASSWORD });
    const cookie = cookieJar.last();
    expect(cookie?.name).toBe("tq_session");
    expect(cookie?.options).toEqual({ httpOnly: true, secure: false, sameSite: "lax", path: "/", maxAge: 30 * 86_400 });
    const db = await getDb();
    const sessions = await db.select().from(schema.sessions);
    expect(sessions.map((s) => s.id)).toEqual([sha256(cookie!.value)]);
    expect(sessions[0].userAgent).toBe("vitest");
  });

  it("marks the cookie Secure when the site is served over HTTPS", async () => {
    await registerUser(DANA);
    setEnv({ APP_URL: "https://quotes.example.com" });
    await call(login, "/api/auth/login", { email: DANA.email, password: PASSWORD });
    expect(cookieJar.last()?.options.secure).toBe(true);
  });

  it("replaces the session the browser already had", async () => {
    const user = await registerUser(DANA);
    const old = await createSession(user.id);
    await call(login, "/api/auth/login", { email: DANA.email, password: PASSWORD }, { session: old.token });
    expect(await findSessionUser(old.token)).toBeNull();
    expect(await signedInAs()).toBe(DANA.email);
  });

  describe("next", () => {
    async function redirectFor(next: unknown): Promise<unknown> {
      const res = await call(login, "/api/auth/login", { email: DANA.email, password: PASSWORD, next });
      expect(res.status).toBe(200);
      return res.data.redirect;
    }

    it("returns to a page inside the dashboard", async () => {
      const user = await registerUser(DANA);
      await createBusiness(user, { name: "Reyes Roofing" });
      expect(await redirectFor("/app/leads/led_123?tab=estimate")).toBe("/app/leads/led_123?tab=estimate");
    });

    it("ignores anything that could leave the site", async () => {
      const user = await registerUser(DANA);
      await createBusiness(user, { name: "Reyes Roofing" });
      for (const next of ["https://evil.example/app", "//evil.example", "/\\evil.example", "/app//evil.example", "/login", "javascript:alert(1)"]) {
        expect(await redirectFor(next)).toBe("/app");
      }
    });

    it("still sends a user without a business to setup", async () => {
      await registerUser(DANA);
      expect(await redirectFor("/app/leads")).toBe("/app/setup");
    });
  });

  describe("rate limiting", () => {
    it("allows 10 attempts per 15 minutes from one address, even across accounts", async () => {
      await registerUser(DANA);
      for (let i = 0; i < 10; i++) {
        const res = await call(login, "/api/auth/login", { email: `guess${i}@example.com`, password: "wrong" }, { ip: "198.51.100.20" });
        expect(res.status).toBe(401);
      }
      const blocked = await call(login, "/api/auth/login", { email: DANA.email, password: PASSWORD }, { ip: "198.51.100.20" });
      expect(blocked.status).toBe(429);
      const seconds = Number(blocked.headers.get("retry-after"));
      expect(seconds).toBeGreaterThan(0);
      expect(seconds).toBeLessThanOrEqual(15 * 60);
      expect(cookieJar.writes).toHaveLength(0);
      // Someone else is unaffected.
      expect((await call(login, "/api/auth/login", { email: DANA.email, password: PASSWORD }, { ip: "198.51.100.21" })).status).toBe(200);
    });

    it("allows 10 attempts per 15 minutes on one account, even from many addresses", async () => {
      await registerUser(DANA);
      for (let i = 0; i < 10; i++) {
        const res = await call(login, "/api/auth/login", { email: " Dana@Example.com", password: "wrong" }, { ip: `198.51.100.${30 + i}` });
        expect(res.status).toBe(401);
      }
      const blocked = await call(login, "/api/auth/login", { email: DANA.email, password: PASSWORD }, { ip: "198.51.100.99" });
      expect(blocked.status).toBe(429);
      expect(cookieJar.writes).toHaveLength(0);
    });
  });
});

describe("POST /api/auth/logout", () => {
  it("ends the session and expires the cookie", async () => {
    const user = await registerUser(DANA);
    const session = await createSession(user.id);
    const res = await call(logout, "/api/auth/logout", undefined, { session: session.token });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ redirect: "/login" });
    expect(await findSessionUser(session.token)).toBeNull();
    expect(cookieJar.last()).toMatchObject({ name: "tq_session", value: "", options: { maxAge: 0, httpOnly: true, path: "/" } });
  });

  it("cannot be triggered from another site", async () => {
    const user = await registerUser(DANA);
    const session = await createSession(user.id);
    const res = await call(logout, "/api/auth/logout", undefined, { session: session.token, headers: { origin: "https://evil.example" } });
    expect(res.status).toBe(403);
    expect(await findSessionUser(session.token)).not.toBeNull();
  });
});

describe("POST /api/auth/forgot", () => {
  it("gives the same answer whether or not the email has an account", async () => {
    await registerUser(DANA);
    outbox.length = 0;
    const known = await call(forgot, "/api/auth/forgot", { email: "Dana@Example.com" });
    const unknown = await call(forgot, "/api/auth/forgot", { email: "nobody@example.com" });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(unknown.data).toEqual(known.data);
    await vi.waitFor(() => expect(outbox.map((e) => [e.kind, e.to])).toEqual([["password_reset", DANA.email]]));
  });

  it("answers before the reset work is done, so its timing does not show whether an account exists", async () => {
    await registerUser(DANA);
    outbox.length = 0;
    const res = await call(forgot, "/api/auth/forgot", { email: DANA.email });
    expect(res.status).toBe(200);
    // The reply is already back while the link is still being stored and emailed.
    expect(outbox).toHaveLength(0);
    await nextResetToken();
  });

  it("sends at most 3 reset emails an hour to one address, whoever asks", async () => {
    await registerUser(DANA);
    outbox.length = 0;
    for (let i = 0; i < 3; i++) expect((await call(forgot, "/api/auth/forgot", { email: DANA.email }, { ip: `198.51.100.${40 + i}` })).status).toBe(200);
    expect((await call(forgot, "/api/auth/forgot", { email: DANA.email }, { ip: "198.51.100.50" })).status).toBe(429);
    // Letter case and spaces do not make a new address.
    expect((await call(forgot, "/api/auth/forgot", { email: " DANA@example.COM " }, { ip: "198.51.100.51" })).status).toBe(429);
    await vi.waitFor(() => expect(outbox).toHaveLength(3));
    // The cap applies to addresses without an account too, so it gives nothing away.
    for (let i = 0; i < 3; i++) expect((await call(forgot, "/api/auth/forgot", { email: "nobody@example.com" }, { ip: `198.51.100.${60 + i}` })).status).toBe(200);
    expect((await call(forgot, "/api/auth/forgot", { email: "nobody@example.com" }, { ip: "198.51.100.70" })).status).toBe(429);
  });
});

describe("POST /api/auth/reset", () => {
  it("sets the password, ends other sessions and signs this browser in", async () => {
    const user = await registerUser(DANA);
    const elsewhere = await createSession(user.id);
    await call(forgot, "/api/auth/forgot", { email: DANA.email });
    const token = await nextResetToken();

    const res = await call(reset, "/api/auth/reset", { token, password: "a brand new secret" });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ redirect: "/app/setup" });
    expect(await findSessionUser(elsewhere.token)).toBeNull();
    expect(await signedInAs()).toBe(DANA.email);
    expect((await call(login, "/api/auth/login", { email: DANA.email, password: "a brand new secret" })).status).toBe(200);
    expect((await call(login, "/api/auth/login", { email: DANA.email, password: PASSWORD })).status).toBe(401);
  });

  it("refuses a used or altered link without signing anyone in", async () => {
    await registerUser(DANA);
    await call(forgot, "/api/auth/forgot", { email: DANA.email });
    const token = await nextResetToken();
    await call(reset, "/api/auth/reset", { token, password: "a brand new secret" });
    cookieJar.writes.length = 0;

    for (const bad of [token, token.slice(0, -2) + "zz"]) {
      const res = await call(reset, "/api/auth/reset", { token: bad, password: "yet another secret" });
      expect(res.status).toBe(400);
      expect(res.error?.message).toMatch(/invalid or has expired/i);
    }
    expect(cookieJar.writes).toHaveLength(0);
  });
});

describe("POST /api/auth/password", () => {
  it("requires a session", async () => {
    const res = await call(password, "/api/auth/password", { current: PASSWORD, next: "a brand new secret" });
    expect(res.status).toBe(401);
  });

  it("changes the password, signs other devices out and keeps this one signed in", async () => {
    const user = await registerUser(DANA);
    const here = await createSession(user.id);
    const elsewhere = await createSession(user.id);

    const wrong = await call(password, "/api/auth/password", { current: "nope", next: "a brand new secret" }, { session: here.token });
    expect(wrong.status).toBe(400);
    expect(wrong.error?.fields?.current).toBeTruthy();

    const res = await call(password, "/api/auth/password", { current: PASSWORD, next: "a brand new secret" }, { session: here.token });
    expect(res.status).toBe(200);
    expect(await findSessionUser(elsewhere.token)).toBeNull();
    expect(await findSessionUser(here.token)).toBeNull();
    expect(await signedInAs()).toBe(DANA.email);
  });
});

describe("PATCH /api/auth/account", () => {
  it("renames the signed-in user", async () => {
    const user = await registerUser(DANA);
    const session = await createSession(user.id);
    const res = await call(account, "/api/auth/account", { name: " Dana R. Reyes " }, { method: "PATCH", session: session.token });
    expect(res.data).toEqual({ name: "Dana R. Reyes" });
    expect((await findSessionUser(session.token))?.name).toBe("Dana R. Reyes");
    expect((await call(account, "/api/auth/account", { name: "x" }, { method: "PATCH" })).status).toBe(401);
  });
});
