import "server-only";
import path from "node:path";
import fs from "node:fs";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "./schema";
import { env, isProduction, isTest } from "../env";

/**
 * One query-builder type for both drivers. The embedded driver (PGlite) exposes
 * the same Postgres dialect API, so it is cast to the node-postgres type.
 */
export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

interface DbState {
  db: Db;
  driver: "postgres" | "embedded";
  pool: Pool | null;
  close: () => Promise<void>;
  ready: Promise<void> | null;
}

const globalKey = Symbol.for("tradequotes.db");
type GlobalWithDb = typeof globalThis & { [globalKey]?: DbState | Promise<DbState> };
const g = globalThis as GlobalWithDb;

const MIGRATIONS_DIR = path.join(process.cwd(), "drizzle");

async function createState(): Promise<DbState> {
  const url = env().DATABASE_URL;
  if (url) {
    const needsSsl = /sslmode=(require|verify)/.test(url) || /neon\.tech|supabase\.co|amazonaws\.com/.test(url);
    const pool = new Pool({
      connectionString: url,
      max: Math.max(2, Number(env().DB_POOL_MAX) || 8),
      // Hosted Postgres suspends after a few idle minutes and drops held connections; let them go first.
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 15_000,
      ...(needsSsl && !/sslmode=/.test(url) ? { ssl: { rejectUnauthorized: false } } : {}),
    });
    // A dropped idle connection must not crash the process.
    pool.on("error", (err) => console.error("[db] idle client error:", err.message));
    return { db: drizzlePg(pool, { schema }), driver: "postgres", pool, close: () => pool.end(), ready: null };
  }

  if (isProduction() && env().ALLOW_EMBEDDED_DB !== "true") {
    throw new Error(
      "DATABASE_URL is not set. Add a PostgreSQL database (on Replit: Tools → Database) so your data survives restarts.",
    );
  }

  // Zero-setup development database: Postgres compiled to WebAssembly, stored on disk.
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle: drizzlePglite } = await import("drizzle-orm/pglite");
  let client: InstanceType<typeof PGlite>;
  if (isTest()) {
    client = new PGlite();
  } else {
    const dir = path.join(process.cwd(), ".data", "pglite");
    fs.mkdirSync(dir, { recursive: true });
    client = new PGlite(dir);
  }
  await client.waitReady;
  const db = drizzlePglite(client, { schema }) as unknown as Db;
  return { db, driver: "embedded", pool: null, close: () => client.close(), ready: null };
}

async function state(): Promise<DbState> {
  if (!g[globalKey]) g[globalKey] = createState();
  return g[globalKey];
}

async function runMigrations(s: DbState): Promise<void> {
  if (!fs.existsSync(path.join(MIGRATIONS_DIR, "meta", "_journal.json"))) {
    throw new Error(`No migrations found in ${MIGRATIONS_DIR}. Run "npm run db:generate".`);
  }
  if (s.pool) {
    // Session-level advisory lock on one dedicated connection serialises concurrent boots.
    const client = await s.pool.connect();
    try {
      await client.query("select pg_advisory_lock($1)", [727001]);
      await migratePg(drizzlePg(client), { migrationsFolder: MIGRATIONS_DIR });
    } finally {
      await client.query("select pg_advisory_unlock($1)", [727001]).catch(() => undefined);
      client.release();
    }
  } else {
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    await migrate(s.db as never, { migrationsFolder: MIGRATIONS_DIR });
  }
}

/** Connected, migrated database. Safe to call from anywhere; work happens once. */
export async function getDb(): Promise<Db> {
  const s = await state();
  if (!s.ready) {
    s.ready = runMigrations(s).catch((err) => {
      s.ready = null;
      throw err;
    });
  }
  await s.ready;
  return s.db;
}

export async function dbDriver(): Promise<"postgres" | "embedded"> {
  return (await state()).driver;
}

export async function closeDb(): Promise<void> {
  const current = g[globalKey];
  if (!current) return;
  g[globalKey] = undefined;
  await (await current).close();
}

/** Rows from a raw `db.execute(sql…)` call, regardless of driver. */
export function rowsOf<T = Record<string, unknown>>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const rows = (result as { rows?: unknown }).rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

export { schema };
