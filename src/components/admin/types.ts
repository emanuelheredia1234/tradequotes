/**
 * What the operator's system status page shows. Never secrets, environment
 * variable values, customer contact details or message contents.
 */

export interface TableSize {
  table: string;
  rows: number;
  /** On-disk size in bytes including indexes; null when the database cannot say. */
  bytes: number | null;
}

export interface JobCount {
  type: string;
  queued: number;
  running: number;
  succeeded: number;
  failed: number;
}

export interface FailedJob {
  id: string;
  type: string;
  attempts: number;
  /** Last error with addresses, phone numbers and links removed. */
  error: string;
  finishedAt: string | null;
  businessName: string | null;
}

export interface FeatureMode {
  key: "ai" | "email" | "publishing" | "database" | "storage" | "video" | "rate_limits";
  label: string;
  /** False when the feature runs in demo or fallback mode. */
  live: boolean;
  /** What happens now, e.g. "Rule-based fallbacks only". */
  detail: string;
  /** Environment variables to set to turn it on (names only). */
  enableWith: string[];
}

export interface EmailFailure {
  id: string;
  kind: string;
  error: string;
  at: string;
}

export interface BusinessRow {
  id: string;
  name: string;
  slug: string;
  tradeId: string;
  createdAt: string;
  photos: number;
  requests: number;
  posts: number;
}

export type SystemStatus = {
  database: { driver: "postgres" | "embedded"; tables: TableSize[] };
  worker: {
    mode: "inline" | "off";
    running: boolean;
    queued: number;
    runningJobs: number;
    /** Queued jobs already due, and how late the oldest is in seconds. */
    overdue: number;
    oldestOverdueSeconds: number | null;
  };
  jobs: JobCount[];
  failedJobs: FailedJob[];
  features: FeatureMode[];
  emailFailures: EmailFailure[];
  businesses: BusinessRow[];
  generatedAt: string;
};
