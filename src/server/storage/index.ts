import "server-only";
import path from "node:path";
import fs from "node:fs/promises";
import { eq, sql } from "drizzle-orm";
import { dbDriver, getDb, rowsOf, schema } from "../db/client";
import { env, isReplit, isReplitDeployment } from "../env";
import { logger } from "../log";
import { contentTypeForKey } from "./content-type";

const log = logger("storage");

export interface StoredObject {
  data: Buffer;
  contentType: string;
  size: number;
}

export interface StorageDriver {
  readonly name: "local" | "db" | "replit";
  /** False when files can vanish on restart or redeploy. */
  readonly persistent: boolean;
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  /** Inclusive byte range; drivers without native support slice in memory. */
  getRange(key: string, start: number, end: number): Promise<{ data: Buffer; contentType: string; total: number } | null>;
  head(key: string): Promise<{ contentType: string; size: number } | null>;
  delete(key: string): Promise<void>;
}

const KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,400}$/;

function assertKey(key: string): void {
  if (!KEY_RE.test(key) || key.includes("..") || key.includes("//")) throw new Error("Invalid storage key");
}

// ───────────────────────────── local filesystem ─────────────────────────────

function localDriver(root: string, persistent: boolean): StorageDriver {
  const file = (key: string) => path.join(root, key);
  return {
    name: "local",
    persistent,
    async put(key, data) {
      assertKey(key);
      await fs.mkdir(path.dirname(file(key)), { recursive: true });
      await fs.writeFile(file(key), data);
    },
    async get(key) {
      assertKey(key);
      const data = await fs.readFile(file(key)).catch(() => null);
      return data ? { data, contentType: contentTypeForKey(key), size: data.length } : null;
    },
    async getRange(key, start, end) {
      assertKey(key);
      const handle = await fs.open(file(key), "r").catch(() => null);
      if (!handle) return null;
      try {
        const total = (await handle.stat()).size;
        const last = Math.min(end, total - 1);
        const length = Math.max(0, last - start + 1);
        const buffer = Buffer.alloc(length);
        if (length > 0) await handle.read(buffer, 0, length, start);
        return { data: buffer, contentType: contentTypeForKey(key), total };
      } finally {
        await handle.close();
      }
    },
    async head(key) {
      assertKey(key);
      const stat = await fs.stat(file(key)).catch(() => null);
      return stat ? { contentType: contentTypeForKey(key), size: stat.size } : null;
    },
    async delete(key) {
      assertKey(key);
      await fs.rm(file(key), { force: true });
    },
  };
}

// ───────────────────────────── database (bytea) ─────────────────────────────

function dbStorageDriver(): StorageDriver {
  return {
    name: "db",
    persistent: true,
    async put(key, data, contentType) {
      assertKey(key);
      const db = await getDb();
      await db
        .insert(schema.blobs)
        .values({ key, data, contentType, size: data.length })
        .onConflictDoUpdate({ target: schema.blobs.key, set: { data, contentType, size: data.length } });
    },
    async get(key) {
      assertKey(key);
      const db = await getDb();
      const [row] = await db.select().from(schema.blobs).where(eq(schema.blobs.key, key));
      return row ? { data: row.data, contentType: row.contentType, size: row.size } : null;
    },
    async getRange(key, start, end) {
      assertKey(key);
      const db = await getDb();
      const length = Math.max(0, end - start + 1);
      const rows = rowsOf<{ chunk: Uint8Array; content_type: string; size: number }>(
        await db.execute(
          sql`select substring(data from ${start + 1} for ${length}) as chunk, content_type, size from blobs where key = ${key}`,
        ),
      );
      const row = rows[0];
      if (!row) return null;
      return { data: Buffer.from(row.chunk), contentType: row.content_type, total: Number(row.size) };
    },
    async head(key) {
      assertKey(key);
      const db = await getDb();
      const [row] = await db
        .select({ contentType: schema.blobs.contentType, size: schema.blobs.size })
        .from(schema.blobs)
        .where(eq(schema.blobs.key, key));
      return row ?? null;
    },
    async delete(key) {
      assertKey(key);
      const db = await getDb();
      await db.delete(schema.blobs).where(eq(schema.blobs.key, key));
    },
  };
}

// ───────────────────────────── selection ─────────────────────────────

const globalKey = Symbol.for("tradequotes.storage");
type G = typeof globalThis & { [globalKey]?: Promise<StorageDriver> };

async function choose(): Promise<StorageDriver> {
  const e = env();
  const localRoot = path.resolve(e.STORAGE_DIR ?? path.join(process.cwd(), ".data", "storage"));
  const wanted = e.STORAGE_DRIVER;
  const bucket = e.APP_STORAGE_BUCKET_ID ?? e.REPLIT_BUCKET_ID ?? e.DEFAULT_OBJECT_STORAGE_BUCKET_ID;

  // On Replit, App Storage needs no keys: use it whenever a bucket exists for the project.
  if (wanted === "replit" || (!wanted && (bucket || isReplit()))) {
    try {
      const { replitDriver } = await import("./replit");
      const driver = await replitDriver(bucket, isReplitDeployment() ? "prod" : "dev");
      log.info("using Replit App Storage");
      return driver;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (wanted === "replit") log.warn("Replit App Storage unavailable, falling back", { reason });
      else log.info("no App Storage bucket found; using the fallback store", { reason });
    }
  }
  if (wanted === "local") return localDriver(localRoot, false);
  // With a real Postgres database, keep files there so they survive redeploys with zero setup.
  if (wanted === "db" || (await dbDriver()) === "postgres") {
    log.info("using database file storage");
    return dbStorageDriver();
  }
  return localDriver(localRoot, false);
}

/** The configured storage backend. */
export function storage(): Promise<StorageDriver> {
  const g = globalThis as G;
  return (g[globalKey] ??= choose());
}

export function resetStorage(): void {
  (globalThis as G)[globalKey] = undefined;
}
