import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb, schema } from "../db/client";
import { env } from "../env";

let cached: string | null = null;

/**
 * Instance secret for signing links and hashing IPs. Comes from APP_SECRET when
 * set; otherwise one is generated once and kept in the database so the app
 * needs no manual setup.
 */
export async function appSecret(): Promise<string> {
  if (cached) return cached;
  const fromEnv = env().APP_SECRET;
  if (fromEnv && fromEnv.length >= 16) return (cached = fromEnv);
  const db = await getDb();
  const [row] = await db.select().from(schema.appConfig).where(eq(schema.appConfig.key, "app_secret"));
  if (row && typeof row.value === "string") return (cached = row.value);
  const generated = randomBytes(48).toString("base64url");
  await db.insert(schema.appConfig).values({ key: "app_secret", value: generated }).onConflictDoNothing();
  const [again] = await db.select().from(schema.appConfig).where(eq(schema.appConfig.key, "app_secret"));
  return (cached = typeof again?.value === "string" ? again.value : generated);
}

export function sha256(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Keyed signature of `value` for one purpose; a signature for one purpose never validates another. */
export async function sign(purpose: string, value: string): Promise<string> {
  return createHmac("sha256", await appSecret())
    .update(purpose + "\n" + value)
    .digest("base64url");
}

export async function verifySignature(purpose: string, value: string, signature: string): Promise<boolean> {
  const expected = Buffer.from(await sign(purpose, value));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Stable, non-reversible fingerprint of an IP address for spam checks. */
export async function hashIp(ip: string): Promise<string> {
  return (await sign("ip", ip)).slice(0, 32);
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
