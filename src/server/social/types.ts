import "server-only";
import { PLATFORMS, PLATFORM_ORDER } from "@/lib/labels";
import type { SocialPlatform } from "@/lib/types";

/**
 * Types shared by the live Upload-Post client, the simulated client and the
 * services built on them. Everything here is our own normalised vocabulary:
 * provider field names stop at the client boundary.
 */

/** Every platform a contractor can connect, in the order the dashboard offers them. */
export const SOCIAL_PLATFORMS: readonly SocialPlatform[] = PLATFORM_ORDER;

export const PLATFORM_LABELS = Object.fromEntries(PLATFORM_ORDER.map((platform) => [platform, PLATFORMS[platform].label])) as Record<SocialPlatform, string>;

export function isSocialPlatform(value: unknown): value is SocialPlatform {
  return typeof value === "string" && (SOCIAL_PLATFORMS as readonly string[]).includes(value);
}

/**
 * What can be done about a failure:
 * reconnect      the contractor must reconnect or finish setting up the account
 * fix_content    the media or text must change; sending it again as is will fail again
 * retry_later    transient or quota: the same post can go out later
 * check_account  outcome unknown: it may be live, so look before posting again
 * plan           the platform account's plan does not allow it
 * operator       our own credentials or account are broken
 * unknown        not classified: never retried automatically
 */
export type RetryClass = "reconnect" | "fix_content" | "retry_later" | "check_account" | "plan" | "operator" | "unknown";

/** Why a request to the provider was refused or could not be made. Derived from HTTP status, error code and body shape only. */
export type RequestFailure =
  | "unauthorized"
  | "forbidden"
  | "account_not_found"
  | "plan_required"
  | "profile_limit"
  | "profile_blocked"
  | "profile_not_found"
  | "no_connected_platforms"
  | "invalid_request"
  | "platform_reauth"
  | "not_found"
  | "conflict"
  | "idempotency_in_flight"
  | "too_late"
  | "nothing_to_retry"
  | "job_not_finished"
  | "retry_media_expired"
  | "scheduled_posts_limit"
  | "monthly_limit"
  | "daily_platform_cap"
  | "rate_limited"
  | "server"
  | "network"
  | "circuit_open"
  | "bad_response"
  | "unknown";

export type ResultState = "published" | "inbox" | "failed" | "skipped" | "pending";

/**
 * One platform's outcome, whichever of the provider's four shapes it arrived in
 * (synchronous upload answer, status read, history row, webhook).
 */
export interface NormalisedResult {
  /** Provider platform key, lower-cased. May be a platform we do not know. */
  platform: string;
  state: ResultState;
  postUrl: string | null;
  postId: string | null;
  errorCode: string | null;
  /** Provider wording. Operator-only: it can name other tenants and the provider's own dashboard. */
  errorText: string | null;
  retryClass: RetryClass | null;
  failureStage: string | null;
  restrictionReason: string | null;
  restrictedUntil: Date | null;
  /** The provider's own hint, when it sends one. */
  retryable: boolean | null;
  warnings: string[];
  /** A later retry of this platform, as reported on the original request. */
  retriedIn: { requestId: string; success: boolean; postUrl: string | null } | null;
  publishedAt: Date | null;
  /** True when nothing was really posted (simulated client). */
  simulated: boolean;
  /** The provider entry with account-wide fields removed. Operator-only. */
  raw: Record<string, unknown>;
}

export type StatusPhase = "not_found" | "pending" | "running" | "done" | "approval";

export interface NormalisedStatus {
  phase: StatusPhase;
  /** The provider's status word, kept as an open string: new values appear over time. */
  status: string;
  requestId: string | null;
  jobId: string | null;
  externalId: string | null;
  completed: number | null;
  total: number | null;
  results: NormalisedResult[];
  retries: { requestId: string; retryOfRequestId: string | null; results: NormalisedResult[] }[];
}

/** Answer to an upload call. */
export type SubmitOutcome =
  /** Accepted for background processing: read the status with `requestId`. */
  | { kind: "accepted"; httpStatus: number; requestId: string; raw: Record<string, unknown> }
  /** Held by the provider until its date: read the status with `jobId` after that. */
  | { kind: "scheduled"; httpStatus: number; jobId: string; requestId: string | null; scheduledFor: Date | null; raw: Record<string, unknown> }
  /** Finished within the request: the per-platform results are final. */
  | { kind: "finished"; httpStatus: number; requestId: string | null; results: NormalisedResult[]; raw: Record<string, unknown> }
  /** Team approval flow on the provider account. Not expected with an API key of our own. */
  | { kind: "pending_approval"; httpStatus: number; raw: Record<string, unknown> };

export interface MediaFile {
  data: Uint8Array;
  filename: string;
  contentType: string;
}

interface UploadBase {
  /** Provider profile name of the business. */
  profile: string;
  platforms: SocialPlatform[];
  /** Per-platform texts and options, keyed by the provider's form field names. */
  fields: Record<string, string>;
  /** Repeated form fields, keyed with their "[]" suffix, e.g. "tags[]". */
  lists?: Record<string, string[]>;
  /** Sent as request_id and as the Idempotency-Key header: a resend with the same value never posts twice. */
  requestId: string;
  /** Our own correlation label, echoed back by status reads and webhooks. */
  externalId: string;
  /** Null publishes as soon as possible. */
  scheduledAt?: Date | null;
}

export interface UploadPhotosInput extends UploadBase {
  photos: MediaFile[];
}

export interface UploadVideoInput extends UploadBase {
  video: MediaFile;
  /** JPEG used as the Reel cover on Instagram and Facebook. */
  cover?: MediaFile | null;
}

export type UploadRef = { requestId: string } | { jobId: string };

export type CancelOutcome = { kind: "cancelled" } | { kind: "too_late" } | { kind: "not_found" };

export type RetryOutcome =
  | { kind: "retried"; requestId: string; jobId: string | null; retriedPlatforms: string[]; raw: Record<string, unknown> }
  /** Nothing failed, or an earlier retry already published it: platform -> request that published it. */
  | { kind: "nothing_to_retry"; publishedIn: Record<string, string> }
  | { kind: "job_not_finished" }
  /** The provider no longer has the media: upload again as a new post. */
  | { kind: "media_expired" }
  | { kind: "not_found" };

export interface ProfileAccount {
  platform: string;
  /** The platform's own id for the account; stable across reconnects. */
  accountId: string | null;
  handle: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  reauthRequired: boolean;
  capabilities: string[];
}

export interface NormalisedProfile {
  username: string;
  /** Connected accounts only. */
  accounts: ProfileAccount[];
}

/** A Facebook Page, LinkedIn Page, Pinterest board or Google Business location. */
export interface Destination {
  id: string;
  name: string;
  pictureUrl: string | null;
}

export interface DestinationList {
  options: Destination[];
  /** Destination pinned to the profile at the provider, when the platform supports pinning. */
  selectedId: string | null;
}

export interface ConnectUrlInput {
  profile: string;
  redirectUrl: string;
  logoUrl: string | null;
  title: string;
  description: string;
  buttonText: string;
  platforms: SocialPlatform[];
}

export type PlanTier = "free" | "basic" | "professional" | "advanced" | "business" | "unknown";

export interface ProviderAccount {
  /** Operator-only. */
  email: string | null;
  plan: string | null;
  tier: PlanTier;
  usage: { used: number | null; limit: number | null; remaining: number | null; unlimited: boolean; resetsAt: Date | null } | null;
  simulated: boolean;
}

/** Everything the app asks of the publishing provider. Implemented by the live REST client and by the simulation. */
export interface SocialClient {
  /** True when nothing leaves this server: results are invented and must be labelled as such. */
  readonly simulated: boolean;
  uploadPhotos(input: UploadPhotosInput): Promise<SubmitOutcome>;
  uploadVideo(input: UploadVideoInput): Promise<SubmitOutcome>;
  getStatus(ref: UploadRef): Promise<NormalisedStatus>;
  cancelScheduled(jobId: string): Promise<CancelOutcome>;
  retryFailed(ref: UploadRef): Promise<RetryOutcome>;
  /** Resolves `created: false` when the profile already existed. */
  createProfile(username: string, displayName: string): Promise<{ created: boolean }>;
  getProfile(username: string): Promise<NormalisedProfile | null>;
  deleteProfile(username: string): Promise<void>;
  /** A short-lived credential for the profile: hand it to the browser, never store or log it. */
  generateConnectUrl(input: ConnectUrlInput): Promise<{ url: string }>;
  listFacebookPages(profile: string): Promise<DestinationList>;
  /** Null clears the pin. */
  pinFacebookPage(profile: string, pageId: string | null): Promise<void>;
  listLinkedinPages(profile: string): Promise<DestinationList>;
  pinLinkedinPage(profile: string, pageId: string | null): Promise<void>;
  listPinterestBoards(profile: string): Promise<DestinationList>;
  listGoogleBusinessLocations(profile: string): Promise<DestinationList>;
  pinGoogleBusinessLocation(profile: string, locationId: string | null): Promise<void>;
  disconnectAccount(profile: string, platform: SocialPlatform): Promise<void>;
  me(): Promise<ProviderAccount>;
}
