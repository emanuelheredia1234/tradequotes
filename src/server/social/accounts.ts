import "server-only";
import { eq } from "drizzle-orm";
import { PLATFORMS } from "@/lib/labels";
import type { ConnectedAccount, SocialPlatform, SocialState } from "@/lib/types";
import { completeOnboardingStep } from "../businesses/service";
import { getDb, schema } from "../db/client";
import type { Business } from "../db/schema";
import { appUrl, isProduction } from "../env";
import { badRequest } from "../http/errors";
import { errorMessage, logger } from "../log";
import { assetUrl, getAsset } from "../media/assets";
import { sha256 } from "../security/secret";
import { socialClient } from "./client";
import { isUploadPostError } from "./errors";
import { PLATFORM_LABELS, SOCIAL_PLATFORMS, type Destination, type DestinationList, type PlanTier, type SocialClient } from "./types";

const log = logger("social");

type Targets = SocialState["targets"];
type TargetKey = keyof Targets;

/** Platforms that post to a destination inside the account, and where we remember which one. */
const TARGET_KEYS = {
  facebook: "facebookPageId",
  linkedin: "linkedinPageId",
  pinterest: "pinterestBoardId",
  google_business: "googleBusinessLocationId",
} as const satisfies Partial<Record<SocialPlatform, TargetKey>>;

type TargetPlatform = keyof typeof TARGET_KEYS;
const TARGET_PLATFORMS = Object.keys(TARGET_KEYS) as TargetPlatform[];

/** Without one of these a post has nowhere to go. LinkedIn is absent: with no Page chosen it posts to the member's own profile. */
const DESTINATION_REQUIRED: Partial<Record<SocialPlatform, string>> = {
  facebook: "Facebook Page",
  pinterest: "Pinterest board",
  google_business: "Google Business location",
};

/**
 * Provider profile name of a business: stable, derived from the business id
 * alone, and limited to lowercase letters, digits and underscores (the name
 * is compared without case and can never be changed). Non-production
 * environments get their own prefix so they can share one provider account
 * with production without colliding.
 */
export function profileUsername(businessId: string): string {
  return `${isProduction() ? "tq" : "tqdev"}_${sha256(businessId).slice(0, 24)}`;
}

/** Applies a change to the stored social state under a row lock, so a sync and a settings change cannot overwrite each other. */
async function updateSocial(businessId: string, mutate: (social: SocialState) => SocialState): Promise<Business | null> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(schema.businesses).where(eq(schema.businesses.id, businessId)).for("update");
    if (!row) return null;
    const [updated] = await tx
      .update(schema.businesses)
      .set({ social: mutate(row.social), updatedAt: new Date() })
      .where(eq(schema.businesses.id, businessId))
      .returning();
    return updated ?? null;
  });
}

/** The business's provider profile, created on first use. */
export async function ensureProfile(business: Pick<Business, "id" | "name" | "social">): Promise<string> {
  if (business.social.profile) return business.social.profile;
  const username = profileUsername(business.id);
  // "Already exists" is success: an earlier attempt may have created it and failed before saving.
  await socialClient().createProfile(username, business.name);
  await updateSocial(business.id, (social) => ({ ...social, profile: social.profile ?? username }));
  return username;
}

async function publicLogoUrl(business: Pick<Business, "id" | "logoAssetId">): Promise<string | null> {
  // The provider's page loads the logo from the internet; a localhost or private address would show a broken image.
  if (!business.logoAssetId || !appUrl().startsWith("https://")) return null;
  const asset = await getAsset(business.logoAssetId);
  return asset && asset.businessId === business.id && asset.visibility === "public" ? assetUrl(asset) : null;
}

/**
 * A fresh link to the provider's hosted "connect your accounts" page.
 * The link is a credential for the profile (valid 48 hours): it is minted on
 * every click, handed to the browser and never stored or logged.
 */
export async function connectUrl(business: Business, opts: { platform?: SocialPlatform } = {}): Promise<string> {
  const client = socialClient();
  const profile = await ensureProfile(business);
  const logoUrl = await publicLogoUrl(business);
  const mint = () =>
    client.generateConnectUrl({
      profile,
      redirectUrl: `${appUrl()}/app/settings/social?connected=1`,
      logoUrl,
      title: opts.platform ? `Connect ${PLATFORM_LABELS[opts.platform]}` : "Connect your social accounts",
      description: `Choose where ${business.name.trim()} posts. You can disconnect an account at any time.`,
      buttonText: "Back to TradeQuotes",
      platforms: opts.platform ? [opts.platform] : [...SOCIAL_PLATFORMS],
    });
  try {
    return (await mint()).url;
  } catch (err) {
    if (!isUploadPostError(err) || err.failure !== "profile_not_found") throw err;
    // Our record says the profile exists but the provider lost it: create it again under the same name, once.
    await client.createProfile(profile, business.name);
    return (await mint()).url;
  }
}

function accountName(platform: SocialPlatform, account: { handle: string | null; displayName: string | null }): string {
  if (account.handle) return account.handle.startsWith("@") ? account.handle : `@${account.handle}`;
  return account.displayName ?? PLATFORM_LABELS[platform];
}

const listers: Record<TargetPlatform, (client: SocialClient, profile: string) => Promise<DestinationList>> = {
  facebook: (client, profile) => client.listFacebookPages(profile),
  linkedin: (client, profile) => client.listLinkedinPages(profile),
  pinterest: (client, profile) => client.listPinterestBoards(profile),
  google_business: (client, profile) => client.listGoogleBusinessLocations(profile),
};

async function pinDestination(client: SocialClient, profile: string, platform: TargetPlatform, id: string | null): Promise<void> {
  if (platform === "facebook") await client.pinFacebookPage(profile, id);
  else if (platform === "linkedin") await client.pinLinkedinPage(profile, id);
  else if (platform === "google_business") await client.pinGoogleBusinessLocation(profile, id);
  // Pinterest has no pin at the provider: the board id is sent with every upload.
}

/**
 * Works out where each platform posts.
 * Facebook and Google Business: a destination pinned at the provider wins
 * (the contractor may have picked it on the hosted connect page); with
 * exactly one Page or location it is pinned for them. LinkedIn follows the
 * provider's pin, and none means the member's own profile. Pinterest keeps
 * our stored board while it still exists.
 */
async function resolveTargets(client: SocialClient, profile: string, accounts: ConnectedAccount[], stored: Targets): Promise<{ targets: Targets; needReconnect: SocialPlatform[] }> {
  const targets: Targets = {};
  const needReconnect: SocialPlatform[] = [];
  await Promise.all(
    TARGET_PLATFORMS.map(async (platform) => {
      const key = TARGET_KEYS[platform];
      const account = accounts.find((a) => a.platform === platform);
      if (!account) return;
      const previous = stored[key];
      if (!account.healthy) {
        // A dead connection cannot list anything; keep the choice for when it is reconnected.
        if (previous) targets[key] = previous;
        return;
      }
      try {
        const list = await listers[platform](client, profile);
        const exists = (id: string | undefined | null): id is string => Boolean(id) && list.options.some((o) => o.id === id);
        if (platform === "pinterest") {
          if (exists(previous)) targets[key] = previous;
        } else if (list.selectedId) {
          targets[key] = list.selectedId;
        } else if (platform !== "linkedin" && list.options.length === 1) {
          await pinDestination(client, profile, platform, list.options[0].id);
          targets[key] = list.options[0].id;
        }
      } catch (err) {
        if (isUploadPostError(err) && err.failure === "platform_reauth") needReconnect.push(platform);
        else log.warn("could not read destinations", { platform, error: errorMessage(err) });
        if (previous) targets[key] = previous;
      }
    }),
  );
  return { targets, needReconnect };
}

/** Job and on-demand refresh: reads the profile at the provider and stores which accounts are connected, healthy and where they post. */
export async function syncSocialAccounts(businessId: string): Promise<Record<string, unknown>> {
  const db = await getDb();
  const [business] = await db.select().from(schema.businesses).where(eq(schema.businesses.id, businessId));
  if (!business) return { skipped: "business not found" };
  const client = socialClient();
  const syncedAt = new Date().toISOString();

  let profile = business.social.profile;
  if (!profile) {
    // A live profile is only created when the contractor first connects (profiles are a paid, limited resource).
    if (!client.simulated) {
      await updateSocial(businessId, (social) => ({ ...social, accounts: [], syncedAt }));
      return { connected: 0 };
    }
    profile = await ensureProfile(business);
  }

  const remote = await client.getProfile(profile);
  if (!remote) {
    // The provider no longer has this profile: forget it so the next connect creates it again.
    await updateSocial(businessId, (social) => ({ ...social, profile: null, accounts: [], syncedAt }));
    log.warn("provider profile is gone; cleared", { businessId });
    return { connected: 0, profileMissing: true };
  }

  const accounts: ConnectedAccount[] = [];
  for (const platform of SOCIAL_PLATFORMS) {
    const account = remote.accounts.find((a) => a.platform === platform);
    if (account) accounts.push({ platform, name: accountName(platform, account), avatarUrl: account.avatarUrl, healthy: !account.reauthRequired });
  }
  const { targets, needReconnect } = await resolveTargets(client, profile, accounts, business.social.targets);
  for (const account of accounts) if (needReconnect.includes(account.platform)) account.healthy = false;

  const updated = await updateSocial(businessId, (social) => ({ ...social, profile, accounts, targets, syncedAt }));
  if (updated && accounts.length) await completeOnboardingStep(updated, "social");
  return { connected: accounts.length, needReconnect: accounts.filter((a) => !a.healthy).map((a) => a.platform) };
}

/** Flags connections a publish attempt found dead, without waiting for the next sync. */
export async function markNeedsReconnect(businessId: string, platforms: readonly SocialPlatform[]): Promise<void> {
  if (!platforms.length) return;
  await updateSocial(businessId, (social) => ({
    ...social,
    accounts: social.accounts.map((account) => (platforms.includes(account.platform) ? { ...account, healthy: false } : account)),
  }));
}

export interface TargetChoice {
  platform: TargetPlatform;
  label: string;
  /** What is being chosen, e.g. "Facebook Page". */
  noun: string;
  connected: boolean;
  /** False for LinkedIn, where "none" means the member's own profile. */
  required: boolean;
  selectedId: string | null;
  options: Destination[];
  /** True when the list could not be read just now; the stored choice is still shown. */
  unavailable: boolean;
}

const TARGET_NOUNS: Record<TargetPlatform, string> = {
  facebook: "Facebook Page",
  linkedin: "LinkedIn Page",
  pinterest: "Pinterest board",
  google_business: "Google Business location",
};

/** Pages, boards and locations to choose from, read live from the provider. */
export async function listTargets(business: Business): Promise<TargetChoice[]> {
  const client = socialClient();
  const profile = business.social.profile;
  return Promise.all(
    TARGET_PLATFORMS.map(async (platform): Promise<TargetChoice> => {
      const account = business.social.accounts.find((a) => a.platform === platform);
      const base = {
        platform,
        label: PLATFORM_LABELS[platform],
        noun: TARGET_NOUNS[platform],
        connected: Boolean(account),
        required: platform in DESTINATION_REQUIRED,
        selectedId: business.social.targets[TARGET_KEYS[platform]] ?? null,
      };
      if (!profile || !account || !account.healthy) return { ...base, options: [], unavailable: Boolean(account) };
      try {
        const list = await listers[platform](client, profile);
        return { ...base, options: list.options, unavailable: false };
      } catch (err) {
        log.warn("could not read destinations", { platform, error: errorMessage(err) });
        return { ...base, options: [], unavailable: true };
      }
    }),
  );
}

export type TargetsPatch = { [K in TargetKey]?: string | null };

/** Stores the chosen destinations after checking each id against the provider's own list, and pins them there. */
export async function setTargets(business: Business, patch: TargetsPatch): Promise<SocialState> {
  const client = socialClient();
  const profile = business.social.profile;
  const changes: { platform: TargetPlatform; id: string | null }[] = [];
  const problems: Record<string, string> = {};

  for (const platform of TARGET_PLATFORMS) {
    const key = TARGET_KEYS[platform];
    const value = patch[key];
    if (value === undefined) continue;
    const account = business.social.accounts.find((a) => a.platform === platform);
    if (!profile || !account) {
      problems[key] = `Connect ${PLATFORM_LABELS[platform]} first.`;
      continue;
    }
    if (value !== null) {
      const list = await listers[platform](client, profile);
      if (!list.options.some((o) => o.id === value)) {
        problems[key] = `That ${TARGET_NOUNS[platform]} is not available on the connected account.`;
        continue;
      }
    }
    changes.push({ platform, id: value });
  }
  if (Object.keys(problems).length) throw badRequest("Please check your choices.", problems);

  for (const change of changes) await pinDestination(client, profile ?? "", change.platform, change.id);
  const updated = await updateSocial(business.id, (social) => {
    const targets: Targets = { ...social.targets };
    for (const change of changes) {
      if (change.id === null) delete targets[TARGET_KEYS[change.platform]];
      else targets[TARGET_KEYS[change.platform]] = change.id;
    }
    return { ...social, targets };
  });
  return updated?.social ?? business.social;
}

/** Removes one platform from the business's profile. */
export async function disconnect(business: Business, platform: SocialPlatform): Promise<SocialState> {
  const profile = business.social.profile;
  if (profile) await socialClient().disconnectAccount(profile, platform);
  const updated = await updateSocial(business.id, (social) => {
    const targets: Targets = { ...social.targets };
    if (platform in TARGET_KEYS) delete targets[TARGET_KEYS[platform as TargetPlatform]];
    return { ...social, accounts: social.accounts.filter((a) => a.platform !== platform), targets };
  });
  return updated?.social ?? business.social;
}

// ───────────────────────────── what can be published where ─────────────────────────────

export type UnavailableReason = "not_supported" | "not_connected" | "needs_reconnect" | "needs_destination" | "plan";

export interface PlatformAvailability {
  platform: SocialPlatform;
  label: string;
  /** Name of the connected account, when there is one. */
  account: string | null;
  publishable: boolean;
  reason: UnavailableReason | null;
  /** Why not, in the contractor's words. */
  message: string | null;
}

/** Why a kind of ad is never offered for a platform, whatever is connected. */
function unsupportedReason(platform: SocialPlatform, kind: "image" | "video"): string | null {
  if (PLATFORMS[platform][kind]) return null;
  // Google accepts clips up to 30 seconds and re-encodes anything over 12 MB; our videos are made for Reels and Shorts.
  if (platform === "google_business") return "Google Business Profile posts use a still image. Post an image ad there instead.";
  return kind === "image" ? `${PLATFORM_LABELS[platform]} only takes videos.` : `${PLATFORM_LABELS[platform]} only takes images.`;
}

const PLAN_TTL_MS = 10 * 60_000;
let planCache: { tier: PlanTier; at: number } | null = null;

/** Plan of the platform's provider account, cached: it decides whether TikTok can be offered at all. */
async function providerTier(client: SocialClient): Promise<PlanTier> {
  if (client.simulated) return "unknown";
  if (planCache && Date.now() - planCache.at < PLAN_TTL_MS) return planCache.tier;
  try {
    planCache = { tier: (await client.me()).tier, at: Date.now() };
  } catch (err) {
    // Unknown is treated as allowed: a failed read must not hide a platform that works.
    log.warn("could not read the provider plan", { error: errorMessage(err) });
    planCache = { tier: "unknown", at: Date.now() };
  }
  return planCache.tier;
}

/** Test hook. */
export function resetPlanCache(): void {
  planCache = null;
}

/** Called when an upload is refused for the plan, so the dashboard stops offering the platform straight away. */
export function notePlanRefusal(): void {
  planCache = { tier: "free", at: Date.now() };
}

/**
 * For every platform: can this kind of ad be posted there right now, and if
 * not, why. Reads our stored copy of the connections; callers that need it
 * fresh sync first.
 */
export async function publishablePlatforms(business: Pick<Business, "social">, kind: "image" | "video"): Promise<PlatformAvailability[]> {
  const { accounts, targets } = business.social;
  const needsPlan = accounts.some((a) => a.platform === "tiktok" && a.healthy);
  const tier = needsPlan ? await providerTier(socialClient()) : "unknown";

  return SOCIAL_PLATFORMS.map((platform): PlatformAvailability => {
    const label = PLATFORM_LABELS[platform];
    const account = accounts.find((a) => a.platform === platform);
    const no = (reason: UnavailableReason, message: string): PlatformAvailability => ({ platform, label, account: account?.name ?? null, publishable: false, reason, message });

    const unsupported = unsupportedReason(platform, kind);
    if (unsupported) return no("not_supported", unsupported);
    if (!account) return no("not_connected", `Connect ${label} to post there.`);
    if (!account.healthy) return no("needs_reconnect", `${label} needs to be reconnected.`);
    const noun = DESTINATION_REQUIRED[platform];
    if (noun && isTargetPlatform(platform) && !targets[TARGET_KEYS[platform]]) return no("needs_destination", `Choose a ${noun} to post to.`);
    // TikTok publishing is not part of the provider's free plan; the upload would be refused.
    if (platform === "tiktok" && tier === "free") return no("plan", "TikTok posting is not switched on for this TradeQuotes site yet.");
    return { platform, label, account: account.name, publishable: true, reason: null, message: null };
  });
}

function isTargetPlatform(platform: SocialPlatform): platform is TargetPlatform {
  return platform in TARGET_KEYS;
}
