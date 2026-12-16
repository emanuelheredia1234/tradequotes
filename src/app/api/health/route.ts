import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { workerRunning } from "@/server/jobs/worker";

export const dynamic = "force-dynamic";

/**
 * Anyone may call this, and the production database bills while it is active,
 * so a stream of requests must not turn into a stream of queries: the answer
 * of one database check is reused for a short while.
 */
const REUSE_MS = 15_000;
let last: { at: number; up: boolean } | null = null;

async function databaseUp(): Promise<boolean> {
  if (last && Date.now() - last.at < REUSE_MS) return last.up;
  let up = false;
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    up = true;
  } catch {
    up = false;
  }
  last = { at: Date.now(), up };
  return up;
}

/**
 * Deep health check for uptime monitors: confirms the database answers.
 * The host's own health check uses the static home page instead, so a
 * sleeping database never takes the site down.
 */
export async function GET(): Promise<Response> {
  if (await databaseUp()) {
    return NextResponse.json({ ok: true, database: "up", worker: workerRunning() ? "running" : "off" }, { headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json({ ok: false, database: "down" }, { status: 503, headers: { "Cache-Control": "no-store" } });
}
