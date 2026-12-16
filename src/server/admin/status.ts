import "server-only";
import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { BusinessRow, FeatureMode, JobCount, SystemStatus, TableSize } from "@/components/admin/types";
import { dbDriver, getDb, rowsOf, schema } from "../db/client";
import { aiConfig, emailConfig, socialConfig, workerMode, trustedProxyHops } from "../env";
import { hasFfmpeg } from "../creative/ffmpeg";
import { workerRunning } from "../jobs/worker";
import { storage } from "../storage";
import { redact } from "./redact";

/** Tables worth watching; fixed names, so they can be put into SQL as identifiers. */
const TABLES = ["businesses", "users", "leads", "estimates", "bookings", "assets", "blobs", "creatives", "posts", "jobs", "emails", "events"] as const;
const FAILED_SHOWN = 25;
const EMAIL_FAILURES_SHOWN = 20;
const BUSINESSES_SHOWN = 200;

async function tableSizes(): Promise<TableSize[]> {
  const db = await getDb();
  return Promise.all(
    TABLES.map(async (table) => {
      const [row] = rowsOf<{ rows: number }>(await db.execute(sql`select count(*)::int as rows from ${sql.identifier(table)}`));
      let bytes: number | null = null;
      try {
        const [size] = rowsOf<{ bytes: number | string }>(await db.execute(sql`select pg_total_relation_size(${table}::regclass) as bytes`));
        bytes = size ? Number(size.bytes) : null;
      } catch {
        // Some embedded builds cannot report sizes; the row count is still useful.
        bytes = null;
      }
      return { table, rows: row?.rows ?? 0, bytes };
    }),
  );
}

async function jobCounts(): Promise<JobCount[]> {
  const db = await getDb();
  const rows = await db.select({ type: schema.jobs.type, status: schema.jobs.status, n: count() }).from(schema.jobs).groupBy(schema.jobs.type, schema.jobs.status);
  const byType = new Map<string, JobCount>();
  for (const row of rows) {
    const entry = byType.get(row.type) ?? { type: row.type, queued: 0, running: 0, succeeded: 0, failed: 0 };
    entry[row.status] += row.n;
    byType.set(row.type, entry);
  }
  return [...byType.values()].sort((a, b) => b.failed - a.failed || a.type.localeCompare(b.type));
}

async function features(): Promise<FeatureMode[]> {
  const ai = aiConfig();
  const email = emailConfig();
  const social = socialConfig();
  const driver = await dbDriver();
  const store = await storage();
  const video = hasFfmpeg();
  return [
    {
      key: "ai",
      label: "AI writing and photo checks",
      live: ai.enabled,
      detail: ai.enabled ? `Using ${ai.model}.` : "Rule-based fallbacks only: estimates, ad copy and website reading still work, with simpler wording.",
      enableWith: ["ANTHROPIC_API_KEY", "AI_ENABLED"],
    },
    {
      key: "email",
      label: "Email delivery",
      live: email.driver !== "log",
      detail: email.driver === "log" ? "Emails are stored but not sent to anyone." : `Sending through ${email.driver === "resend" ? "Resend" : "SMTP"}.`,
      enableWith: ["RESEND_API_KEY", "SMTP_URL", "EMAIL_FROM"],
    },
    {
      key: "publishing",
      label: "Social publishing",
      live: social.live,
      detail: social.live ? "Posts go to the connected accounts." : "Connections and posts are simulated; nothing is posted.",
      enableWith: ["UPLOAD_POST_API_KEY", "UPLOAD_POST_WEBHOOK_SECRET"],
    },
    {
      key: "database",
      label: "Database",
      live: driver === "postgres",
      detail: driver === "postgres" ? "PostgreSQL." : "Embedded database for trying the app; not for real customers.",
      enableWith: ["DATABASE_URL"],
    },
    {
      key: "storage",
      label: "File storage",
      live: store.persistent,
      detail: store.persistent ? `Files kept in ${store.name === "replit" ? "Replit App Storage" : store.name === "db" ? "the database" : "a local folder"}.` : "Files are kept in a local folder and can be lost on redeploy.",
      enableWith: ["STORAGE_DRIVER", "APP_STORAGE_BUCKET_ID"],
    },
    {
      key: "video",
      label: "Video ads",
      live: video,
      detail: video ? "ffmpeg found; video ads are rendered." : "ffmpeg is not installed; only image ads are made.",
      enableWith: ["FFMPEG_PATH"],
    },
    {
      key: "rate_limits",
      label: "Visitor addresses for rate limits",
      live: trustedProxyHops() > 0,
      detail:
        trustedProxyHops() > 0
          ? "Visitor addresses are read behind the configured proxies, so they cannot be forged."
          : "Visitors can forge the address used for per-visitor limits. Set the number of proxies in front of the app.",
      enableWith: ["TRUSTED_PROXY_HOPS"],
    },
  ];
}

async function businessRows(): Promise<BusinessRow[]> {
  const db = await getDb();
  const list = await db
    .select({ id: schema.businesses.id, name: schema.businesses.name, slug: schema.businesses.slug, tradeId: schema.businesses.tradeId, createdAt: schema.businesses.createdAt })
    .from(schema.businesses)
    .orderBy(desc(schema.businesses.createdAt))
    .limit(BUSINESSES_SHOWN);
  if (!list.length) return [];
  const ids = list.map((b) => b.id);
  const [photos, requests, posts] = await Promise.all([
    db
      .select({ id: schema.assets.businessId, n: count() })
      .from(schema.assets)
      .where(and(inArray(schema.assets.businessId, ids), eq(schema.assets.kind, "work_photo"), isNull(schema.assets.archivedAt)))
      .groupBy(schema.assets.businessId),
    db
      .select({ id: schema.leads.businessId, n: count() })
      .from(schema.leads)
      .where(and(inArray(schema.leads.businessId, ids), sql`${schema.leads.status} <> 'spam'`))
      .groupBy(schema.leads.businessId),
    db.select({ id: schema.posts.businessId, n: count() }).from(schema.posts).where(inArray(schema.posts.businessId, ids)).groupBy(schema.posts.businessId),
  ]);
  const map = (rows: { id: string; n: number }[]) => new Map(rows.map((r) => [r.id, r.n]));
  const [p, r, s] = [map(photos), map(requests), map(posts)];
  return list.map((b) => ({ ...b, createdAt: b.createdAt.toISOString(), photos: p.get(b.id) ?? 0, requests: r.get(b.id) ?? 0, posts: s.get(b.id) ?? 0 }));
}

/** Everything the operator's status page shows, gathered in parallel. */
export async function systemStatus(now: Date = new Date()): Promise<SystemStatus> {
  const db = await getDb();
  const [driver, tables, jobs, featureList, businesses, failed, emailFailures, [backlog]] = await Promise.all([
    dbDriver(),
    tableSizes(),
    jobCounts(),
    features(),
    businessRows(),
    db
      .select({ id: schema.jobs.id, type: schema.jobs.type, attempts: schema.jobs.attempts, lastError: schema.jobs.lastError, finishedAt: schema.jobs.finishedAt, businessName: schema.businesses.name })
      .from(schema.jobs)
      .leftJoin(schema.businesses, eq(schema.businesses.id, schema.jobs.businessId))
      .where(eq(schema.jobs.status, "failed"))
      .orderBy(desc(schema.jobs.finishedAt), desc(schema.jobs.id))
      .limit(FAILED_SHOWN),
    db
      .select({ id: schema.emails.id, kind: schema.emails.kind, error: schema.emails.error, createdAt: schema.emails.createdAt })
      .from(schema.emails)
      .where(eq(schema.emails.status, "failed"))
      .orderBy(desc(schema.emails.createdAt), desc(schema.emails.id))
      .limit(EMAIL_FAILURES_SHOWN),
    db
      .select({
        queued: sql<number>`count(*) filter (where ${schema.jobs.status} = 'queued')::int`,
        running: sql<number>`count(*) filter (where ${schema.jobs.status} = 'running')::int`,
        overdue: sql<number>`count(*) filter (where ${schema.jobs.status} = 'queued' and ${schema.jobs.runAt} < ${now.toISOString()}::timestamptz - interval '1 minute')::int`,
        oldest: sql<string | null>`min(${schema.jobs.runAt}) filter (where ${schema.jobs.status} = 'queued' and ${schema.jobs.runAt} < ${now.toISOString()}::timestamptz - interval '1 minute')`,
      })
      .from(schema.jobs),
  ]);
  const oldest = backlog?.oldest ? new Date(backlog.oldest) : null;
  return {
    database: { driver, tables },
    worker: {
      mode: workerMode(),
      running: workerRunning(),
      queued: backlog?.queued ?? 0,
      runningJobs: backlog?.running ?? 0,
      overdue: backlog?.overdue ?? 0,
      oldestOverdueSeconds: oldest ? Math.max(0, Math.round((now.getTime() - oldest.getTime()) / 1000)) : null,
    },
    jobs,
    failedJobs: failed.map((j) => ({ id: j.id, type: j.type, attempts: j.attempts, error: redact(j.lastError), finishedAt: j.finishedAt?.toISOString() ?? null, businessName: j.businessName })),
    features: featureList,
    emailFailures: emailFailures.map((e) => ({ id: e.id, kind: e.kind, error: redact(e.error), at: e.createdAt.toISOString() })),
    businesses,
    generatedAt: now.toISOString(),
  };
}
