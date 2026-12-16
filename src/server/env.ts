import "server-only";
import { z } from "zod";

/**
 * Every setting is optional: with nothing configured the app still boots in
 * "demo mode" (embedded database, rule-based estimates, emails kept in an
 * in-app outbox, simulated publishing) so it can be explored before any keys exist.
 */
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  // Core
  DATABASE_URL: z.string().optional(),
  /** Largest number of database connections this process opens (default 8). */
  DB_POOL_MAX: z.string().optional(),
  /** "true" lets a production build run on the embedded database (demos only: data lives on local disk). */
  ALLOW_EMBEDDED_DB: z.string().optional(),
  /** Public base URL, e.g. https://quotes.example.com. Derived from Replit variables when unset. */
  APP_URL: z.string().optional(),
  APP_BASE_URL: z.string().optional(),
  /** Used to sign unsubscribe links and hash IPs. Generated and stored in the database when unset. */
  APP_SECRET: z.string().optional(),
  /** Comma-separated emails that become platform admins once they have reset their password through an emailed link. */
  ADMIN_EMAILS: z.string().optional(),
  /** Set to "false" to stop new contractor sign-ups. */
  ALLOW_SIGNUP: z.string().optional(),
  /** Legal name of whoever runs this installation, shown in the privacy policy and terms. */
  LEGAL_NAME: z.string().optional(),
  /** Address for privacy and support requests, shown on the legal pages. */
  SUPPORT_EMAIL: z.string().optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).optional(),

  // AI
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_BASE_URL: z.string().optional(),
  AI_INTEGRATIONS_ANTHROPIC_API_KEY: z.string().optional(),
  AI_INTEGRATIONS_ANTHROPIC_BASE_URL: z.string().optional(),
  AI_MODEL: z.string().optional(),
  ANTHROPIC_MODEL: z.string().optional(),
  /** Set to "false" to force rule-based behaviour even when a key exists. */
  AI_ENABLED: z.string().optional(),

  // Social publishing (Upload-Post)
  UPLOAD_POST_API_KEY: z.string().optional(),
  UPLOAD_POST_BASE_URL: z.string().optional(),
  UPLOAD_POST_WEBHOOK_SECRET: z.string().optional(),

  // Email
  RESEND_API_KEY: z.string().optional(),
  SMTP_URL: z.string().optional(),
  /** "TradeQuotes <quotes@yourdomain.com>" */
  EMAIL_FROM: z.string().optional(),

  // File storage
  STORAGE_DRIVER: z.enum(["local", "db", "replit"]).optional(),
  STORAGE_DIR: z.string().optional(),
  APP_STORAGE_BUCKET_ID: z.string().optional(),
  REPLIT_BUCKET_ID: z.string().optional(),
  DEFAULT_OBJECT_STORAGE_BUCKET_ID: z.string().optional(),

  // Background work
  /** inline: run the job worker inside the web process (default). off: only the cron endpoint / external worker runs jobs. */
  WORKER_MODE: z.enum(["inline", "off"]).optional(),
  /** Shared secret for /api/cron/tick. */
  CRON_SECRET: z.string().optional(),
  /** Number of proxies in front of the app that append to X-Forwarded-For (see clientIp). */
  TRUSTED_PROXY_HOPS: z.string().optional(),
  /** Longest idle sleep of the worker, in minutes (default 30). */
  JOB_SWEEP_MINUTES: z.string().optional(),

  // Rendering
  /** Height of rendered vertical videos: 1920 (default) or 1280 for small machines. */
  VIDEO_HEIGHT: z.string().optional(),
  FFMPEG_PATH: z.string().optional(),

  // Replit-provided
  REPLIT_DOMAINS: z.string().optional(),
  REPLIT_DEV_DOMAIN: z.string().optional(),
  REPLIT_DEPLOYMENT: z.string().optional(),
  REPL_ID: z.string().optional(),
  PORT: z.string().optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

export function env(): Env {
  if (!cached) cached = schema.parse(process.env);
  return cached;
}

/** Test helper: forget the parsed environment after mutating process.env. */
export function resetEnvCache(): void {
  cached = null;
}

export function isProduction(): boolean {
  return env().NODE_ENV === "production";
}

export function isTest(): boolean {
  return env().NODE_ENV === "test";
}

/** True inside a published Replit deployment. */
export function isReplitDeployment(): boolean {
  return env().REPLIT_DEPLOYMENT === "1";
}

/** True anywhere on Replit (workspace or published app). */
export function isReplit(): boolean {
  const e = env();
  return Boolean(e.REPL_ID || e.REPLIT_DEPLOYMENT || e.REPLIT_DEV_DOMAIN || e.REPLIT_DOMAINS);
}

/** True inside the Replit workspace, where the preview runs in a cross-site iframe. */
export function isReplitWorkspace(): boolean {
  const e = env();
  return Boolean(e.REPLIT_DEV_DOMAIN) && !isReplitDeployment();
}

/** Public origin without a trailing slash. */
export function appUrl(): string {
  const e = env();
  const explicit = (e.APP_URL ?? e.APP_BASE_URL)?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  if (isReplitDeployment() && e.REPLIT_DOMAINS) {
    const first = e.REPLIT_DOMAINS.split(",")[0]?.trim();
    if (first) return `https://${first}`;
  }
  if (e.REPLIT_DEV_DOMAIN) return `https://${e.REPLIT_DEV_DOMAIN}`;
  if (e.REPLIT_DOMAINS) {
    const first = e.REPLIT_DOMAINS.split(",")[0]?.trim();
    if (first) return `https://${first}`;
  }
  return `http://localhost:${e.PORT ?? "5000"}`;
}

export interface AiConfig {
  enabled: boolean;
  apiKey: string | null;
  baseUrl: string | null;
  model: string;
  /** True when requests go straight to Anthropic (not through a proxy), so beta request features are safe to send. */
  firstParty: boolean;
}

export function aiConfig(): AiConfig {
  const e = env();
  const off = e.AI_ENABLED === "false";
  const model = (e.AI_MODEL ?? e.ANTHROPIC_MODEL)?.trim() || "claude-opus-5-5";
  if (e.ANTHROPIC_API_KEY) {
    return { enabled: !off, apiKey: e.ANTHROPIC_API_KEY, baseUrl: e.ANTHROPIC_BASE_URL ?? null, model, firstParty: !e.ANTHROPIC_BASE_URL };
  }
  if (e.AI_INTEGRATIONS_ANTHROPIC_API_KEY && e.AI_INTEGRATIONS_ANTHROPIC_BASE_URL) {
    return {
      enabled: !off,
      apiKey: e.AI_INTEGRATIONS_ANTHROPIC_API_KEY,
      baseUrl: e.AI_INTEGRATIONS_ANTHROPIC_BASE_URL,
      model,
      firstParty: false,
    };
  }
  return { enabled: false, apiKey: null, baseUrl: null, model, firstParty: false };
}

export function emailConfig(): { driver: "resend" | "smtp" | "log"; from: string } {
  const e = env();
  const from = e.EMAIL_FROM?.trim() || "TradeQuotes <onboarding@resend.dev>";
  if (e.RESEND_API_KEY) return { driver: "resend", from };
  if (e.SMTP_URL) return { driver: "smtp", from };
  return { driver: "log", from };
}

export function socialConfig(): { live: boolean; apiKey: string | null; baseUrl: string } {
  const e = env();
  return {
    live: Boolean(e.UPLOAD_POST_API_KEY),
    apiKey: e.UPLOAD_POST_API_KEY ?? null,
    baseUrl: (e.UPLOAD_POST_BASE_URL ?? "https://api.upload-post.com/api").replace(/\/+$/, ""),
  };
}

/** Whether this process runs background jobs itself. Tests drive the queue by hand. */
export function workerMode(): "inline" | "off" {
  const e = env();
  if (e.WORKER_MODE) return e.WORKER_MODE;
  return e.NODE_ENV === "test" ? "off" : "inline";
}

export function jobSweepMinutes(): number {
  const minutes = Number(env().JOB_SWEEP_MINUTES);
  return Number.isFinite(minutes) && minutes >= 1 ? Math.min(minutes, 24 * 60) : 30;
}

export function trustedProxyHops(): number {
  const hops = Number(env().TRUSTED_PROXY_HOPS);
  return Number.isInteger(hops) && hops > 0 && hops < 10 ? hops : 0;
}

export function adminEmails(): string[] {
  return (env().ADMIN_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}
