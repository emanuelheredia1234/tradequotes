import "./mocks";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "@/server/db/client";
import { POST as signup } from "@/app/api/auth/signup/route";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { POST as password } from "@/app/api/auth/password/route";
import { PATCH as account } from "@/app/api/auth/account/route";
import { POST as createBusinessRoute } from "@/app/api/app/business/route";
import { registerUser, safeNextPath } from "@/server/auth/accounts";
import { createSession, findSessionUser } from "@/server/auth/session";
import { createBusiness } from "@/server/businesses/service";
import { appRoute } from "@/server/http/route";
import { call, cookieJar, resetState, setEnv } from "./helpers";

const PASSWORD = "correct horse battery";
const DANA = { name: "Dana Reyes", email: "dana@example.com", password: PASSWORD };

async function signedIn(): Promise<{ userId: string; session: string }> {
  const user = await registerUser(DANA);
  return { userId: user.id, session: (await createSession(user.id)).token };
}

beforeEach(resetState);
afterAll(async () => {
  delete process.env.REPLIT_DEV_DOMAIN;
  await closeDb();
});

describe("sign-up input", () => {
  it("reports every invalid field in one answer", async () => {
    const res = await call(signup, "/api/auth/signup", { name: " ", email: "nope", password: "short" });
    expect(res.status).toBe(400);
    expect(Object.keys(res.error?.fields ?? {}).sort()).toEqual(["email", "name", "password"]);
  });

  it("refuses an over-long name instead of cutting it short", async () => {
    const res = await call(signup, "/api/auth/signup", { ...DANA, name: "a".repeat(81) });
    expect(res.status).toBe(400);
    expect(res.error?.fields?.name).toMatch(/80 characters/);
  });

  it("refuses addresses with characters that do not belong in an email", async () => {
    const res = await call(signup, "/api/auth/signup", { ...DANA, email: 'dana"<x>@example.com' });
    expect(res.error?.fields?.email).toBeTruthy();
  });

  it("cannot be used to make an admin", async () => {
    await registerUser({ ...DANA, email: "owner@example.com" });
    const res = await call(signup, "/api/auth/signup", { ...DANA, isAdmin: true });
    expect(res.status).toBe(400);
    const db = await getDb();
    expect(await db.select().from(schema.users)).toHaveLength(1);
  });
});

describe("login", () => {
  it("refuses a body that is not JSON, which is all a form on another site can send", async () => {
    await registerUser(DANA);
    const res = await call(login, "/api/auth/login", { email: DANA.email, password: PASSWORD }, { headers: { "content-type": "text/plain" } });
    expect(res.status).toBe(403);
    expect(cookieJar.writes).toHaveLength(0);
  });
});

describe("session cookie", () => {
  it("is SameSite=None and Secure inside the Replit workspace preview, which is a cross-site iframe", async () => {
    await registerUser(DANA);
    setEnv({ REPLIT_DEV_DOMAIN: "abc.replit.dev" });
    try {
      await call(login, "/api/auth/login", { email: DANA.email, password: PASSWORD });
      expect(cookieJar.last()?.options).toMatchObject({ httpOnly: true, sameSite: "none", secure: true });
    } finally {
      delete process.env.REPLIT_DEV_DOMAIN;
      setEnv({});
    }
  });

  it("is never readable by scripts and is gone after sign-out", async () => {
    const { session } = await signedIn();
    await call(logout, "/api/auth/logout", undefined, { session });
    expect(cookieJar.last()?.options.httpOnly).toBe(true);
    expect(await findSessionUser(session)).toBeNull();
    // The old token stops working at once, even if a copy of the cookie survives somewhere.
    expect((await call(account, "/api/auth/account", { name: "Mallory" }, { method: "PATCH", session })).status).toBe(401);
  });
});

describe("cross-site requests", () => {
  const evil = { origin: "https://evil.example" };

  it("are refused by every signed-in write", async () => {
    const { session } = await signedIn();
    const cases = [
      () => call(account, "/api/auth/account", { name: "Mallory" }, { method: "PATCH", session, headers: evil }),
      () => call(password, "/api/auth/password", { current: PASSWORD, next: "taken over now" }, { session, headers: evil }),
      () => call(createBusinessRoute, "/api/app/business", { name: "Mallory Roofing" }, { session, headers: evil }),
      () => call(logout, "/api/auth/logout", undefined, { session, headers: evil }),
    ];
    for (const send of cases) expect((await send()).status).toBe(403);
    expect((await findSessionUser(session))?.name).toBe(DANA.name);
    const db = await getDb();
    expect(await db.select().from(schema.businesses)).toHaveLength(0);
  });

  it("are refused without an Origin header when the browser marks them cross-site", async () => {
    const { session } = await signedIn();
    const res = await call(account, "/api/auth/account", { name: "Mallory" }, { method: "PATCH", session, headers: { origin: "", "sec-fetch-site": "cross-site" } });
    expect(res.status).toBe(403);
  });
});

describe("POST /api/auth/password", () => {
  it("limits guesses of the current password per account, whatever address they come from", async () => {
    const { session } = await signedIn();
    for (let i = 0; i < 10; i++) {
      const res = await call(password, "/api/auth/password", { current: `guess ${i}`, next: "taken over now" }, { session, ip: `198.51.100.${100 + i}` });
      expect(res.status).toBe(400);
    }
    const blocked = await call(password, "/api/auth/password", { current: PASSWORD, next: "taken over now" }, { session, ip: "198.51.100.200" });
    expect(blocked.status).toBe(429);
  });
});

describe("POST /api/app/business", () => {
  it("reports every invalid field in one answer", async () => {
    const { session } = await signedIn();
    const res = await call(createBusinessRoute, "/api/app/business", { name: "x", websiteUrl: "not a site", tradeId: "astronaut" }, { session });
    expect(res.status).toBe(400);
    expect(Object.keys(res.error?.fields ?? {}).sort()).toEqual(["name", "tradeId", "websiteUrl"]);
  });

  it.each(["127.0.0.1", "http://169.254.169.254/latest", "10.0.0.5:8080"])("refuses the IP address %s as a website", async (websiteUrl) => {
    const { session } = await signedIn();
    const res = await call(createBusinessRoute, "/api/app/business", { name: "Reyes Roofing", websiteUrl }, { session });
    expect(res.error?.fields?.websiteUrl).toBeTruthy();
  });

  it("ignores no field silently: an owner or slug cannot be chosen", async () => {
    const { session } = await signedIn();
    const res = await call(createBusinessRoute, "/api/app/business", { name: "Reyes Roofing", ownerUserId: "usr_someone_else", slug: "cedar-and-stone" }, { session });
    expect(res.status).toBe(400);
    const db = await getDb();
    expect(await db.select().from(schema.businesses)).toHaveLength(0);
  });
});

describe("dashboard endpoints", () => {
  const probe = appRoute({}, async ({ business }) => ({ businessId: business.id }));

  it("refuse a signed-in user who has no business yet", async () => {
    const { session } = await signedIn();
    const res = await call(probe, "/api/app/probe", undefined, { session });
    expect(res.status).toBe(403);
  });

  it("serve a user with a business, scoped to that business", async () => {
    const { userId, session } = await signedIn();
    const user = (await findSessionUser(session))!;
    const business = await createBusiness(user, { name: "Reyes Roofing" });
    const res = await call<{ businessId: string }>(probe, "/api/app/probe", undefined, { session });
    expect(res.status).toBe(200);
    expect(res.data.businessId).toBe(business.id);
    expect(business.ownerUserId).toBe(userId);
  });

  it("refuse anonymous callers", async () => {
    expect((await call(probe, "/api/app/probe", undefined)).status).toBe(401);
  });
});

describe("safeNextPath dot segments", () => {
  it.each(["/app/../login", "/app/./..", "/app/%2e%2e/login", "/app/%2E%2E/%2e%2e/evil", "/app/.%2e/x", "/app/leads/..?x=1"])("drops %j", (path) => {
    expect(safeNextPath(path)).toBeNull();
  });

  it("keeps ids and file names that merely contain dots", () => {
    expect(safeNextPath("/app/ads/v1.2")).toBe("/app/ads/v1.2");
  });
});
