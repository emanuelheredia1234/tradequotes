import "server-only";
import type { ConnectedAccount, SocialState } from "@/lib/types";
import { getBusiness } from "../businesses/service";
import type { Business } from "../db/schema";
import { serviceUnavailable } from "../http/errors";
import { ensureBioLinks } from "../links/service";
import { errorMessage, logger } from "../log";
import { publishablePlatforms, syncSocialAccounts, type PlatformAvailability } from "./accounts";
import { socialClient } from "./client";
import { isUploadPostError } from "./errors";
import { PROVIDER_UNAVAILABLE } from "./messages";

const log = logger("social");

/** How old our copy of the connections may be before the settings page reads them again. */
export const SYNC_MAX_AGE_MS = 60_000;

/** What the social settings page and the post composer need, in one answer. A type alias so routes can return it as a JSON record. */
export type SocialOverview = {
  /** False when no publishing key is configured: everything is simulated and nothing is posted. */
  live: boolean;
  accounts: ConnectedAccount[];
  targets: SocialState["targets"];
  /** Permanent profile link per platform, for the contractor to paste into each profile. */
  bioLinks: Record<string, string>;
  publishable: { image: PlatformAvailability[]; video: PlatformAvailability[] };
  syncedAt: string | null;
};

/** Runs a provider call for a waiting contractor: a provider failure becomes our own 503 message. */
export async function viaProvider<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (isUploadPostError(err)) throw serviceUnavailable(PROVIDER_UNAVAILABLE);
    throw err;
  }
}

function isStale(social: SocialState, now: number): boolean {
  const at = social.syncedAt ? Date.parse(social.syncedAt) : NaN;
  return !Number.isFinite(at) || now - at > SYNC_MAX_AGE_MS;
}

/**
 * The business's social state. `sync: "if_stale"` refreshes a copy older than
 * a minute and falls back to the stored copy when the provider cannot be
 * reached; `"force"` always reads and reports a provider failure.
 */
export async function socialOverview(business: Business, opts: { sync: "if_stale" | "force" | "never" }): Promise<SocialOverview> {
  let current = business;
  if (opts.sync === "force") {
    await viaProvider(() => syncSocialAccounts(business.id));
    current = (await getBusiness(business.id)) ?? business;
  } else if (opts.sync === "if_stale" && isStale(business.social, Date.now())) {
    try {
      await syncSocialAccounts(business.id);
      current = (await getBusiness(business.id)) ?? business;
    } catch (err) {
      if (!isUploadPostError(err)) throw err;
      log.warn("showing stored social accounts; the provider could not be read", { businessId: business.id, error: errorMessage(err) });
    }
  }
  const [bioLinks, image, video] = await Promise.all([ensureBioLinks(current), publishablePlatforms(current, "image"), publishablePlatforms(current, "video")]);
  return {
    live: !socialClient().simulated,
    accounts: current.social.accounts,
    targets: current.social.targets,
    bioLinks,
    publishable: { image, video },
    syncedAt: current.social.syncedAt,
  };
}
