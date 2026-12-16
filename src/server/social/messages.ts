import "server-only";
import type { PlatformResult, SocialPlatform } from "@/lib/types";
import { PLATFORM_LABELS, type RequestFailure, type RetryClass } from "./types";

/**
 * Everything a contractor reads about a publishing problem is written here,
 * chosen by error code and class. Provider messages are never passed through:
 * they can name other tenants' profiles and send people to the provider's own
 * dashboard, which a contractor has no account for.
 */

export type ContractorAction = NonNullable<PlatformResult["action"]>;

export interface Explanation {
  message: string;
  action: ContractorAction | null;
}

const DESTINATION_WORDS: Partial<Record<SocialPlatform, string>> = {
  facebook: "Facebook Page",
  linkedin: "LinkedIn Page",
  pinterest: "Pinterest board",
  google_business: "Google Business location",
};

const QUOTA_MESSAGES: Record<string, (name: string) => string> = {
  daily_cap_reached: (name) => `${name} has reached its limit of posts for the last 24 hours. Try again tomorrow.`,
  instagram_publishing_limit_reached: (name) => `${name} has reached its limit of posts for the last 24 hours. Try again tomorrow.`,
  youtube_api_quota_exceeded: () => "YouTube uploads are used up for today. Try again tomorrow.",
  youtube_channel_daily_limit: () => "YouTube is not accepting more uploads from your channel today. Try again tomorrow.",
  reached_active_user_cap: () => "TikTok is not accepting more posts through our connection today. Try again tomorrow.",
  x_daily_budget_reached: () => "Posting to X is used up for today. Try again tomorrow.",
  cost_cap_reached: (name) => `Posting to ${name} is paused for now. Try again later.`,
  platform_integration_paused: (name) => `Posting to ${name} is paused for now. Try again later.`,
  platform_rate_limited: (name) => `${name} asked us to slow down. Try again in a little while.`,
};

const CONTENT_MESSAGES: Record<string, (name: string) => string> = {
  content_duplicate: (name) => `${name} refused this post because it matches something you posted recently. Change the ad or its caption, then post again.`,
  content_rejected: (name) => `${name} refused the content of this post. Change the ad or its caption, then post again.`,
  media_invalid_format: (name) => `${name} could not use this ad's file. Render the ad again, then post again.`,
  invalid_video_file: (name) => `${name} could not use this video (size or length). Render the ad again, then post again.`,
  tiktok_media_rejected: () => "TikTok refused this ad's file. Render the ad again, then post again.",
  MEDIA_LIMITS: () => "This file is outside what Google Business Profile accepts. Post a still image there instead.",
  tiktok_privacy_unavailable: () => "Your TikTok account cannot post publicly. Check the account's privacy setting in the TikTok app, then post again.",
};

/** Plain-language explanation of a failed platform result. */
export function explainResultFailure(platform: SocialPlatform, input: { retryClass: RetryClass | null; errorCode: string | null; restrictionReason?: string | null }): Explanation {
  const name = PLATFORM_LABELS[platform];
  const code = input.errorCode ?? "";
  switch (input.retryClass) {
    case "reconnect":
      if (code === "config_target_missing" || code === "pinterest_secret_board") {
        const what = DESTINATION_WORDS[platform] ?? `${name} destination`;
        return { message: `Choose which ${what} to post to under Settings, Social accounts, then post again.`, action: "reconnect" };
      }
      if (code === "account_checkpoint_required") {
        return { message: `${name} wants you to confirm it is you. Log in to ${name} directly, complete the security check, then post again.`, action: "check_account" };
      }
      if (code === "account_restricted") {
        return { message: `${name} has restricted this account. Log in to ${name} to see what it asks for, then post again.`, action: "check_account" };
      }
      if (code === "profile_platform_mapping_invalid") {
        return { message: `${name} is not connected. Connect it under Settings, Social accounts, then post again.`, action: "reconnect" };
      }
      return { message: `Your ${name} connection has expired or is missing a permission. Reconnect ${name} under Settings, Social accounts, then post again.`, action: "reconnect" };
    case "fix_content":
      return { message: (CONTENT_MESSAGES[code] ?? CONTENT_MESSAGES.content_rejected)(name), action: "fix_content" };
    case "retry_later":
      if (code === "account_restricted") return { message: `${name} has temporarily limited posting from this account. Try again later.`, action: "wait" };
      return { message: (QUOTA_MESSAGES[code] ?? ((n: string) => `${n} had a problem and the post did not go through. You can try again.`))(name), action: "wait" };
    case "check_account":
      return { message: `We could not confirm whether this reached ${name}. Check your ${name} account before posting it again, so it is not posted twice.`, action: "check_account" };
    case "plan":
    case "operator":
      return { message: `Posting to ${name} is unavailable on our side right now. We have been alerted; you do not need to do anything.`, action: null };
    default:
      return { message: `${name} did not publish this post. You can try again; contact support if it keeps happening.`, action: null };
  }
}

/** A TikTok post that landed in the app's drafts instead of going live. */
export function explainInboxDraft(): Explanation {
  return { message: "TikTok saved this as a draft instead of publishing it. Open the TikTok app, find it in your inbox and publish it there.", action: "check_account" };
}

export function explainSkipped(platform: SocialPlatform): Explanation {
  return explainResultFailure(platform, { retryClass: "reconnect", errorCode: "profile_platform_mapping_invalid" });
}

/** A target the provider never reported on before we stopped waiting. */
export function explainStalled(platform: SocialPlatform): Explanation {
  return explainResultFailure(platform, { retryClass: "check_account", errorCode: null });
}

export function explainMissingMedia(): Explanation {
  return { message: "This ad's file is missing. Render the ad again, then post again.", action: "fix_content" };
}

/** Explanation of an upload the provider refused outright (nothing was sent to any platform). */
export function explainRequestFailure(platform: SocialPlatform, failure: RequestFailure): Explanation {
  const name = PLATFORM_LABELS[platform];
  switch (failure) {
    case "no_connected_platforms":
      return explainSkipped(platform);
    case "daily_platform_cap":
      return { message: QUOTA_MESSAGES.daily_cap_reached(name), action: "wait" };
    case "invalid_request":
    case "bad_response":
      return { message: `We could not prepare this post for ${name}. Nothing was published. We have been alerted.`, action: null };
    case "server":
    case "network":
    case "rate_limited":
    case "idempotency_in_flight":
      return { message: `We could not reach the publishing service, so this was not sent to ${name}. You can try again.`, action: "wait" };
    default:
      return { message: `Posting to ${name} is unavailable on our side right now. We have been alerted; you do not need to do anything.`, action: null };
  }
}

/**
 * An upload whose answer never came back: the provider may have it. Trying again is safe because the resend
 * carries the same idempotency key, and once that key has expired the post is marked for checking instead.
 */
export function explainUnconfirmedHandoff(platform: SocialPlatform): Explanation {
  const name = PLATFORM_LABELS[platform];
  return { message: `We lost contact with the publishing service while sending this to ${name}, so we cannot tell yet whether it went out. You can try again: it will not be posted twice.`, action: "wait" };
}

/** Shown by API routes when a provider call fails while the contractor is waiting. */
export const PROVIDER_UNAVAILABLE = "We could not reach the publishing service. Nothing was changed; please try again in a few minutes.";
