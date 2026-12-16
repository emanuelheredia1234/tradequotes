import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { NextRequest } from "next/server";
import { getDb, schema } from "@/server/db/client";
import { SESSION_COOKIE, createSession } from "@/server/auth/session";
import { createBusiness } from "@/server/businesses/service";
import { resetEnvCache } from "@/server/env";
import { resetStorage } from "@/server/storage";
import { newId } from "@/lib/ids";
import type { Business, User } from "@/server/db/schema";

export const ORIGIN = "http://localhost:5000";

/** Points the storage layer at a fresh temp directory; returns the directory and a cleanup function. */
export async function useLocalStorage(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tq-media-"));
  process.env.STORAGE_DRIVER = "local";
  process.env.STORAGE_DIR = dir;
  resetEnvCache();
  resetStorage();
  return { dir, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

export interface Tenant {
  user: User;
  business: Business;
  /** Cookie header value of a signed-in session for `user`. */
  cookie: string;
}

let counter = 0;

export async function createUser(opts: { isAdmin?: boolean } = {}): Promise<{ user: User; cookie: string }> {
  const db = await getDb();
  counter += 1;
  const [user] = await db
    .insert(schema.users)
    .values({ id: newId("usr"), email: `person${counter}@example.com`, passwordHash: "not-a-real-hash", name: `Person ${counter}`, isAdmin: opts.isAdmin ?? false })
    .returning();
  const { token } = await createSession(user.id);
  return { user, cookie: `${SESSION_COOKIE}=${token}` };
}

export async function createTenant(name: string): Promise<Tenant> {
  const { user, cookie } = await createUser();
  const business = await createBusiness(user, { name, tradeId: "general" });
  return { user, business, cookie };
}

/** A distinct solid-colour JPEG per call, so unrelated tests never collide on the duplicate check. */
export function photo(width = 640, height = 480): Promise<Buffer> {
  counter += 1;
  const background = { r: (counter * 37) % 256, g: (counter * 91) % 256, b: (counter * 53) % 256 };
  return sharp({ create: { width, height, channels: 3, background } }).jpeg({ quality: 90 }).toBuffer();
}

export function get(pathname: string, headers: Record<string, string> = {}, method: "GET" | "HEAD" = "GET"): NextRequest {
  return new NextRequest(ORIGIN + pathname, { method, headers });
}

export function json(method: "PATCH" | "DELETE", pathname: string, body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(ORIGIN + pathname, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function upload(
  pathname: string,
  fields: Record<string, string>,
  file: { data: Buffer; name?: string; type?: string } | null,
  headers: Record<string, string> = {},
): NextRequest {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  if (file) form.set("file", new File([new Uint8Array(file.data)], file.name ?? "photo.jpg", { type: file.type ?? "image/jpeg" }));
  return new NextRequest(ORIGIN + pathname, { method: "POST", body: form, headers });
}

export const params = <P extends Record<string, string>>(value: P) => ({ params: Promise.resolve(value) });

export async function errorOf(res: Response): Promise<{ code: string; message: string; fields?: Record<string, string> }> {
  return ((await res.json()) as { error: { code: string; message: string; fields?: Record<string, string> } }).error;
}
