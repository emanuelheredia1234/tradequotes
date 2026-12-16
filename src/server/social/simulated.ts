import "server-only";
import type { SocialPlatform } from "@/lib/types";
import {
  PLATFORM_LABELS,
  isSocialPlatform,
  type CancelOutcome,
  type DestinationList,
  type NormalisedResult,
  type NormalisedStatus,
  type ProfileAccount,
  type SocialClient,
  type SubmitOutcome,
  type UploadPhotosInput,
  type UploadVideoInput,
} from "./types";

/**
 * Stand-in for the publishing provider when no API key is configured, so the
 * whole product can be tried before any account exists. It pretends a profile
 * with five connected accounts, accepts every upload and reports it finished.
 *
 * Nothing leaves this server. Everything it returns is flagged `simulated`,
 * accounts are named "Demo ...", and no result ever carries a post URL, so the
 * UI cannot present a simulated post as a real one.
 *
 * It keeps no record of uploads: a scheduled job's platforms and time are
 * encoded in its id, so status reads keep working across restarts.
 */

const DEMO_PLATFORMS: readonly SocialPlatform[] = ["facebook", "instagram", "google_business", "tiktok", "youtube"];

const DEMO_PAGE = { id: "demo-facebook-page", name: "Demo Facebook Page", pictureUrl: null };
const DEMO_LOCATION = { id: "locations/demo", name: "Demo Google Business location", pictureUrl: null };

/** The provider refuses to cancel a job within its last minute; the simulation keeps the same rule. */
const CANCEL_LOCK_MS = 60_000;

const JOB_PREFIX = "sim_";

interface SimulatedJob {
  platforms: string[];
  at: number;
}

function encodeJob(job: SimulatedJob): string {
  return JOB_PREFIX + Buffer.from(JSON.stringify({ p: job.platforms, t: job.at })).toString("base64url");
}

function decodeJob(jobId: string): SimulatedJob | null {
  if (!jobId.startsWith(JOB_PREFIX)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(jobId.slice(JOB_PREFIX.length), "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const { p, t } = parsed as { p?: unknown; t?: unknown };
    if (!Array.isArray(p) || typeof t !== "number") return null;
    return { platforms: p.filter((v): v is string => typeof v === "string"), at: t };
  } catch {
    return null;
  }
}

function publishedResult(platform: string, at: Date): NormalisedResult {
  return {
    platform,
    state: "published",
    postUrl: null,
    postId: null,
    errorCode: null,
    errorText: null,
    retryClass: null,
    failureStage: null,
    restrictionReason: null,
    restrictedUntil: null,
    retryable: null,
    warnings: [],
    retriedIn: null,
    publishedAt: at,
    simulated: true,
    raw: { simulated: true },
  };
}

/** Accounts a demo user disconnected, per profile. Process memory only: a restart brings the demo accounts back. */
const globalKey = Symbol.for("tradequotes.social.simulated");
type G = typeof globalThis & { [globalKey]?: Map<string, Set<string>> };
const disconnected: Map<string, Set<string>> = ((globalThis as G)[globalKey] ??= new Map());

export function createSimulatedClient(now: () => number = () => Date.now()): SocialClient {
  const connected = (profile: string, platform: SocialPlatform) => !disconnected.get(profile)?.has(platform);

  function submit(input: UploadPhotosInput | UploadVideoInput): SubmitOutcome {
    const at = input.scheduledAt && input.scheduledAt.getTime() > now() ? input.scheduledAt : null;
    if (at) {
      const jobId = encodeJob({ platforms: input.platforms, at: at.getTime() });
      return { kind: "scheduled", httpStatus: 202, jobId, requestId: null, scheduledFor: at, raw: { simulated: true } };
    }
    const results = input.platforms.map((platform) => publishedResult(platform, new Date(now())));
    return { kind: "finished", httpStatus: 200, requestId: input.requestId, results, raw: { simulated: true } };
  }

  const list = (profile: string, platform: SocialPlatform, option: DestinationList["options"][number]): DestinationList =>
    connected(profile, platform) ? { options: [option], selectedId: option.id } : { options: [], selectedId: null };

  return {
    simulated: true,

    async uploadPhotos(input) {
      return submit(input);
    },

    async uploadVideo(input) {
      return submit(input);
    },

    async getStatus(ref): Promise<NormalisedStatus> {
      const base = { requestId: null, jobId: null, externalId: null, retries: [] };
      const job = "jobId" in ref ? decodeJob(ref.jobId) : null;
      // Immediate uploads are answered as finished, so only scheduled jobs are ever looked up.
      if (!job || !("jobId" in ref)) return { ...base, phase: "not_found", status: "not_found", completed: null, total: null, results: [] };
      if (now() < job.at) return { ...base, jobId: ref.jobId, phase: "pending", status: "pending", completed: 0, total: job.platforms.length, results: [] };
      const results = job.platforms.map((platform) => publishedResult(platform, new Date(job.at)));
      return { ...base, jobId: ref.jobId, phase: "done", status: "completed", completed: results.length, total: results.length, results };
    },

    async cancelScheduled(jobId): Promise<CancelOutcome> {
      const job = decodeJob(jobId);
      if (!job) return { kind: "not_found" };
      return job.at - now() <= CANCEL_LOCK_MS ? { kind: "too_late" } : { kind: "cancelled" };
    },

    async retryFailed() {
      // Simulated uploads never fail, so there is never anything to send again.
      return { kind: "nothing_to_retry", publishedIn: {} };
    },

    async createProfile() {
      return { created: true };
    },

    async getProfile(username) {
      const accounts: ProfileAccount[] = DEMO_PLATFORMS.filter((platform) => connected(username, platform)).map((platform) => ({
        platform,
        accountId: `demo-${platform}`,
        handle: null,
        displayName: `Demo ${PLATFORM_LABELS[platform]}`,
        avatarUrl: null,
        reauthRequired: false,
        capabilities: [],
      }));
      return { username, accounts };
    },

    async deleteProfile(username) {
      disconnected.delete(username);
    },

    async generateConnectUrl(input) {
      // "Connecting" in the demo restores the demo accounts and returns straight to our own page.
      disconnected.delete(input.profile);
      const url = new URL(input.redirectUrl);
      url.searchParams.set("simulated", "1");
      return { url: url.toString() };
    },

    async listFacebookPages(profile) {
      return list(profile, "facebook", DEMO_PAGE);
    },

    async pinFacebookPage() {},

    async listLinkedinPages() {
      return { options: [], selectedId: null };
    },

    async pinLinkedinPage() {},

    async listPinterestBoards() {
      return { options: [], selectedId: null };
    },

    async listGoogleBusinessLocations(profile) {
      return list(profile, "google_business", DEMO_LOCATION);
    },

    async pinGoogleBusinessLocation() {},

    async disconnectAccount(profile, platform) {
      if (!isSocialPlatform(platform)) return;
      const set = disconnected.get(profile) ?? new Set<string>();
      set.add(platform);
      disconnected.set(profile, set);
    },

    async me() {
      return { email: null, plan: null, tier: "unknown", usage: null, simulated: true };
    },
  };
}
