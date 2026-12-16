import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { workerRunning } from "@/server/jobs/worker";

export const dynamic = "force-dynamic";

/**
 * Deep health check for uptime monitors: confirms the database answers.
 * The host's own health check uses the static home page instead, so a
 * sleeping database never takes the site down.
 */
export async function GET(): Promise<Response> {
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    return NextResponse.json({ ok: true, database: "up", worker: workerRunning() ? "running" : "off" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ ok: false, database: "down" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
