import type {
  CancelOutcome,
  ConnectUrlInput,
  DestinationList,
  NormalisedProfile,
  NormalisedResult,
  NormalisedStatus,
  ProviderAccount,
  RetryOutcome,
  SocialClient,
  SubmitOutcome,
  UploadPhotosInput,
  UploadRef,
  UploadVideoInput,
} from "@/server/social/types";
import type { SocialPlatform } from "@/lib/types";

export type Upload = (UploadPhotosInput & { kind: "photos" }) | (UploadVideoInput & { kind: "video" });

/** A platform result as the live client would normalise it. */
export function result(platform: string, state: NormalisedResult["state"], extra: Partial<NormalisedResult> = {}): NormalisedResult {
  return {
    platform,
    state,
    postUrl: state === "published" ? `https://example.com/${platform}/1` : null,
    postId: state === "published" ? `${platform}-1` : null,
    errorCode: null,
    errorText: null,
    retryClass: null,
    failureStage: null,
    restrictionReason: null,
    restrictedUntil: null,
    retryable: null,
    warnings: [],
    retriedIn: null,
    publishedAt: state === "published" ? new Date() : null,
    simulated: false,
    raw: {},
    ...extra,
  };
}

export function status(phase: NormalisedStatus["phase"], results: NormalisedResult[], extra: Partial<NormalisedStatus> = {}): NormalisedStatus {
  const words: Record<NormalisedStatus["phase"], string> = { not_found: "not_found", pending: "pending", running: "in_progress", done: "completed", approval: "pending_approval" };
  return { phase, status: words[phase], requestId: null, jobId: null, externalId: null, completed: null, total: null, results, retries: [], ...extra };
}

const list = (options: DestinationList["options"] = [], selectedId: string | null = null): DestinationList => ({ options, selectedId });

/**
 * Scriptable stand-in for the provider. Every call is recorded; behaviour is
 * set per test through the `on*` handlers. Defaults: uploads are accepted
 * for background processing, the status is "running" with no results.
 */
export class FakeClient implements SocialClient {
  readonly simulated = false;
  uploads: Upload[] = [];
  statusReads: UploadRef[] = [];
  cancels: string[] = [];
  retries: UploadRef[] = [];
  pins: { platform: string; profile: string; id: string | null }[] = [];
  disconnects: { profile: string; platform: SocialPlatform }[] = [];
  connectInputs: ConnectUrlInput[] = [];
  profilesCreated: string[] = [];

  onUpload: (upload: Upload) => Promise<SubmitOutcome> = async (upload) => ({ kind: "accepted", httpStatus: 200, requestId: upload.requestId, raw: {} });
  onStatus: (ref: UploadRef) => Promise<NormalisedStatus> = async () => status("running", []);
  onCancel: (jobId: string) => Promise<CancelOutcome> = async () => ({ kind: "cancelled" });
  onRetry: (ref: UploadRef) => Promise<RetryOutcome> = async () => ({ kind: "retried", requestId: "retry-request", jobId: null, retriedPlatforms: [], raw: {} });
  profile: NormalisedProfile | null = null;
  facebookPages = list();
  linkedinPages = list();
  pinterestBoards = list();
  googleLocations = list();
  account: ProviderAccount = { email: null, plan: "professional", tier: "professional", usage: null, simulated: false };

  uploadPhotos(input: UploadPhotosInput): Promise<SubmitOutcome> {
    const upload: Upload = { ...input, kind: "photos" };
    this.uploads.push(upload);
    return this.onUpload(upload);
  }

  uploadVideo(input: UploadVideoInput): Promise<SubmitOutcome> {
    const upload: Upload = { ...input, kind: "video" };
    this.uploads.push(upload);
    return this.onUpload(upload);
  }

  getStatus(ref: UploadRef): Promise<NormalisedStatus> {
    this.statusReads.push(ref);
    return this.onStatus(ref);
  }

  cancelScheduled(jobId: string): Promise<CancelOutcome> {
    this.cancels.push(jobId);
    return this.onCancel(jobId);
  }

  retryFailed(ref: UploadRef): Promise<RetryOutcome> {
    this.retries.push(ref);
    return this.onRetry(ref);
  }

  async createProfile(username: string): Promise<{ created: boolean }> {
    this.profilesCreated.push(username);
    return { created: true };
  }

  async getProfile(username: string): Promise<NormalisedProfile | null> {
    return this.profile ? { ...this.profile, username } : null;
  }

  async deleteProfile(): Promise<void> {}

  async generateConnectUrl(input: ConnectUrlInput): Promise<{ url: string }> {
    this.connectInputs.push(input);
    return { url: "https://connect.example.com/?token=secret-jwt" };
  }

  async listFacebookPages(): Promise<DestinationList> {
    return this.facebookPages;
  }

  async pinFacebookPage(profile: string, id: string | null): Promise<void> {
    this.pins.push({ platform: "facebook", profile, id });
  }

  async listLinkedinPages(): Promise<DestinationList> {
    return this.linkedinPages;
  }

  async pinLinkedinPage(profile: string, id: string | null): Promise<void> {
    this.pins.push({ platform: "linkedin", profile, id });
  }

  async listPinterestBoards(): Promise<DestinationList> {
    return this.pinterestBoards;
  }

  async listGoogleBusinessLocations(): Promise<DestinationList> {
    return this.googleLocations;
  }

  async pinGoogleBusinessLocation(profile: string, id: string | null): Promise<void> {
    this.pins.push({ platform: "google_business", profile, id });
  }

  async disconnectAccount(profile: string, platform: SocialPlatform): Promise<void> {
    this.disconnects.push({ profile, platform });
  }

  async me(): Promise<ProviderAccount> {
    return this.account;
  }
}

/** A connected-accounts profile as the provider would report it. */
export function connectedProfile(platforms: { platform: SocialPlatform; reauth?: boolean }[]): NormalisedProfile {
  return {
    username: "",
    accounts: platforms.map(({ platform, reauth }) => ({
      platform,
      accountId: `${platform}-account`,
      handle: `${platform}_handle`,
      displayName: null,
      avatarUrl: null,
      reauthRequired: reauth === true,
      capabilities: [],
    })),
  };
}
