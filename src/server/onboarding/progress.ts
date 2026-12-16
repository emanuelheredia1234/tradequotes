import "server-only";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import {
  SETUP_STEPS,
  type ClaimChoice,
  type ClaimKey,
  type OnboardingStatus,
  type ScanState,
  type SetupPhoto,
  type SetupPhotos,
  type SetupProgress,
  type SetupStepId,
  type SetupStepState,
  type WebsiteFacts,
  type WebsiteFindings,
  type WebsiteScanStatus,
} from "@/components/onboarding/types";
import { defaultBrand } from "@/lib/defaults";
import { LIMITS, US_STATES } from "@/lib/dto/settings";
import { plural, truncate } from "@/lib/format";
import type { OnboardingStep, ProfileSuggestions } from "@/lib/types";
import { customerEmailBlocker } from "../businesses/service";
import { logoPath } from "../businesses/public";
import { getDb, schema } from "../db/client";
import { latestJob } from "../jobs/queue";
import { assetPath, listAssets } from "../media/assets";
import type { Business, Job } from "../db/schema";
import type { ConfirmedClaims } from "./suggestions";

/**
 * Where a contractor stands in the first-run setup. Most steps are read from
 * the data itself (photos uploaded, contact details present, ads made), so the
 * checklist can never claim something is done that is not; brand and prices
 * have no such signal and are recorded when the contractor moves past them.
 */

/**
 * Records a step as done in one statement. The job worker and the browser can
 * finish steps at the same moment; a read-modify-write of the whole JSON
 * column would drop one of them.
 */
export async function markStepDone(businessId: string, step: OnboardingStep): Promise<void> {
  const db = await getDb();
  await db
    .update(schema.businesses)
    .set({
      onboarding: sql`jsonb_set(${schema.businesses.onboarding}, '{completed}', coalesce(${schema.businesses.onboarding}->'completed', '[]'::jsonb) || to_jsonb(${step}::text))`,
      updatedAt: new Date(),
    })
    .where(and(eq(schema.businesses.id, businessId), sql`not coalesce(${schema.businesses.onboarding}->'completed', '[]'::jsonb) ? ${step}`));
}

/** Hides or shows the setup checklist on the overview. */
export async function setChecklistDismissed(businessId: string, dismissed: boolean): Promise<void> {
  const db = await getDb();
  await db
    .update(schema.businesses)
    .set({ onboarding: sql`jsonb_set(${schema.businesses.onboarding}, '{dismissed}', to_jsonb(${dismissed}::boolean))`, updatedAt: new Date() })
    .where(eq(schema.businesses.id, businessId));
}

const ANALYZE_JOB = "business.analyze_website" as const;

function scanFrom(business: Business, job: Job | null): Omit<WebsiteScanStatus, "websiteUrl"> {
  const analysis = business.onboarding.websiteAnalysis;
  const progress = job?.progress ?? null;
  const pct = progress?.pct ?? 0;
  const note = progress?.note ?? null;
  if (job?.status === "queued") {
    // A queued job that already ran once failed and waits to try again.
    if (job.attempts > 0) return { state: "retrying", pct: Math.max(pct, 5), note: "The website did not answer. Trying again in a moment", error: null };
    return { state: "queued", pct: 3, note: "Starting", error: null };
  }
  if (job?.status === "running") return { state: "running", pct: Math.max(pct, 5), note: note ?? "Reading your website", error: null };
  if (job?.status === "failed") {
    return { state: "failed", pct: 0, note: null, error: analysis?.status === "failed" && analysis.error ? analysis.error : "We could not read your website automatically. You can fill in your profile by hand." };
  }
  // A finished job that skipped (no website on file) leaves the stored status as it was.
  const state: ScanState = analysis?.status === "done" ? "done" : analysis?.status === "failed" ? "failed" : analysis?.status === "running" ? "running" : "idle";
  return { state, pct: state === "done" ? 100 : 0, note: null, error: state === "failed" ? (analysis?.error ?? null) : null };
}

export async function websiteScanStatus(business: Business): Promise<WebsiteScanStatus> {
  const job = await latestJob(business.id, ANALYZE_JOB);
  return { websiteUrl: business.websiteUrl, ...scanFrom(business, job) };
}

async function counts(businessId: string): Promise<{ photos: number; campaigns: number }> {
  const db = await getDb();
  const [[photos], [campaigns]] = await Promise.all([
    db
      .select({ n: count() })
      .from(schema.assets)
      .where(and(eq(schema.assets.businessId, businessId), eq(schema.assets.kind, "work_photo"), isNull(schema.assets.archivedAt))),
    db.select({ n: count() }).from(schema.campaigns).where(eq(schema.campaigns.businessId, businessId)),
  ]);
  return { photos: photos?.n ?? 0, campaigns: campaigns?.n ?? 0 };
}

/** The contact details the law and the estimate emails need. */
export function detailsComplete(business: Business): boolean {
  return Boolean(business.phone?.trim()) && customerEmailBlocker(business) === null && Boolean(business.profile.ownerName.trim());
}

export async function setupProgress(business: Business, scan?: WebsiteScanStatus): Promise<SetupProgress> {
  const website = scan ?? (await websiteScanStatus(business));
  const { photos, campaigns } = await counts(business.id);
  const completed = new Set(business.onboarding.completed);
  // A reading that found no claims leaves an empty set of suggestions; there is nothing to confirm in it.
  const pendingClaims = claimChoices(business.onboarding.suggestions).length > 0;
  const accounts = business.social.accounts.length;

  const scanning = website.state === "queued" || website.state === "running" || website.state === "retrying";
  const status: Record<SetupStepId, { done: boolean; summary: string }> = {
    website: {
      done: completed.has("website") && !pendingClaims && !scanning,
      summary: scanning
        ? "Reading your website"
        : pendingClaims
          ? "Check what we found on your website"
          : completed.has("website")
            ? "Profile checked"
            : business.websiteUrl
              ? "Read your website to fill in your profile"
              : "Fill in your profile",
    },
    photos: {
      done: photos > 0,
      summary: photos > 0 ? `${plural(photos, "photo")} added` : "Add photos of finished jobs",
    },
    brand: { done: completed.has("brand"), summary: completed.has("brand") ? "Logo, colours and fonts set" : "Check your logo, colours and fonts" },
    prices: { done: completed.has("pricing"), summary: completed.has("pricing") ? "Prices checked" : "Check your starting prices" },
    details: {
      done: detailsComplete(business),
      summary: detailsComplete(business) ? "Phone and mailing address added" : "Needed before estimates can be emailed",
    },
    social: {
      done: accounts > 0,
      summary: accounts > 0 ? `${plural(accounts, "account")} connected` : "Post your ads to them in one go",
    },
    ads: { done: campaigns > 0 || completed.has("campaign"), summary: campaigns > 0 ? "Ads made" : "Made from your photos in a few minutes" },
  };

  const steps: SetupStepState[] = SETUP_STEPS.map((step) => ({ id: step.id, title: step.title, optional: step.optional, done: status[step.id].done, summary: status[step.id].summary }));
  const counted = steps.filter((step) => !step.optional);
  const doneCount = counted.filter((step) => step.done).length;
  const next = steps.find((step) => !step.done && !step.optional) ?? steps.find((step) => !step.done) ?? null;
  return {
    steps,
    doneCount,
    totalCount: counted.length,
    finished: doneCount === counted.length,
    dismissed: business.onboarding.dismissed,
    nextStep: next?.id ?? null,
  };
}

export async function onboardingStatus(business: Business): Promise<OnboardingStatus> {
  const website = await websiteScanStatus(business);
  return { website, progress: await setupProgress(business, website) };
}

// ───────────────────────────── website findings ─────────────────────────────

const STATE_BY_NAME = new Map(US_STATES.map((s) => [s.name.toLowerCase(), s.code]));
const STATE_CODES = new Set(US_STATES.map((s) => s.code));

/** The scan stores the region as the site wrote it ("Texas", "tx"); the form needs a state code. */
function stateCode(region: string | null): string {
  const value = region?.trim() ?? "";
  if (STATE_CODES.has(value.toUpperCase())) return value.toUpperCase();
  return STATE_BY_NAME.get(value.toLowerCase()) ?? "";
}

export function websiteFacts(business: Business): WebsiteFacts {
  return {
    name: business.name,
    websiteUrl: business.websiteUrl ?? "",
    phone: business.phone ?? "",
    email: business.email ?? "",
    addressLine: business.addressLine ?? "",
    city: business.city ?? "",
    region: stateCode(business.region),
    postalCode: business.postalCode ?? "",
    serviceAreas: business.profile.serviceAreas,
    about: business.profile.about,
  };
}

/** Claims from the website, phrased for the contractor to confirm or decline. */
export function claimChoices(suggestions: ProfileSuggestions | null | undefined): ClaimChoice[] {
  if (!suggestions) return [];
  const choices: ClaimChoice[] = [];
  const add = (key: ClaimKey, label: string, detail: string, preselected = true, requires: ClaimKey | null = null) => choices.push({ key, label, detail, preselected, requires });
  if (suggestions.licensed) add("licensed", "You are licensed", "Your website says the business is licensed.");
  if (suggestions.licenseNumber) add("licenseNumber", `Licence number ${suggestions.licenseNumber}`, "Printed next to your ads where your state requires it.", true, "licensed");
  if (suggestions.insured) add("insured", "You are insured", "Your website says the business is insured.");
  if (suggestions.freeEstimates) add("freeEstimates", "Estimates are free", "Your website offers free estimates. Ads and your quote page will say so.");
  if (suggestions.emergencyService) add("emergencyService", "You take emergency calls", "Your website mentions emergency, same-day or 24/7 service.");
  if (suggestions.yearsInBusiness) add("yearsInBusiness", `${plural(suggestions.yearsInBusiness, "year")} in business`, "As stated on your website.");
  if (suggestions.rating) {
    const r = suggestions.rating;
    add("rating", `Rated ${r.value} out of 5 from ${plural(r.count, "review")}`, "The rating published on your website.");
  }
  suggestions.offers.forEach((offer, index) => {
    // Offers end; the site may still show one that has. Only the contractor knows, so none is ticked.
    add(`offer-${index}`, `Offer: ${offer.title}`, offer.details || "Found on your website. Tick it only if it is still running.", false);
  });
  return choices;
}

export async function websiteFindings(business: Business): Promise<WebsiteFindings> {
  const defaults = defaultBrand().colors;
  const colors = business.brand.colors;
  return {
    facts: websiteFacts(business),
    logoUrl: await logoPath(business),
    colors,
    colorsFromSite: colors.primary !== defaults.primary || colors.accent !== defaults.accent,
    reviews: business.profile.reviews.filter((review) => review.source === "website"),
    strengths: business.profile.usps,
    claims: claimChoices(business.onboarding.suggestions),
  };
}

/** Badges a confirmed claim earns, in the words the scan used for them. */
function badgesFor(claims: ConfirmedClaims, profile: Business["profile"]): string[] {
  const licensed = claims.licensed ?? profile.licensed;
  const insured = claims.insured ?? profile.insured;
  const badges: string[] = [];
  if (claims.licensed || claims.insured) {
    if (licensed && insured) badges.push("Licensed & Insured");
    else if (licensed) badges.push("Licensed");
    else if (insured) badges.push("Insured");
  }
  if (claims.freeEstimates) badges.push("Free Estimates");
  if (claims.yearsInBusiness && claims.yearsInBusiness >= 3) badges.push(`${claims.yearsInBusiness} Years in Business`);
  if (claims.emergencyService) badges.push("Emergency Service");
  return badges;
}

const MAX_BADGES = 8;
const MAX_OFFERS = 10;

/**
 * Turns the contractor's ticks into profile changes, using only values the
 * scan stored: the browser says which claims are true, never what they say.
 * Returns null when nothing was confirmed. A licence number is only taken with
 * "licensed", which the profile requires for it.
 */
export function confirmedClaims(suggestions: ProfileSuggestions, accepted: readonly ClaimKey[], profile: Business["profile"]): ConfirmedClaims | null {
  const yes = new Set(accepted);
  const claims: ConfirmedClaims = {};
  if (yes.has("licensed") && suggestions.licensed) claims.licensed = true;
  if (yes.has("insured") && suggestions.insured) claims.insured = true;
  if (yes.has("freeEstimates") && suggestions.freeEstimates) claims.freeEstimates = true;
  if (yes.has("emergencyService") && suggestions.emergencyService) claims.emergencyService = true;
  if (yes.has("licenseNumber") && suggestions.licenseNumber && (claims.licensed || profile.licensed)) claims.licenseNumber = suggestions.licenseNumber;
  if (yes.has("yearsInBusiness") && suggestions.yearsInBusiness) claims.yearsInBusiness = suggestions.yearsInBusiness;
  if (yes.has("rating") && suggestions.rating) claims.rating = suggestions.rating;
  const offers = suggestions.offers.filter((_, index) => yes.has(`offer-${index}`));
  const known = new Set(profile.offers.map((o) => o.title.trim().toLowerCase()));
  const added = offers.filter((o) => !known.has(o.title.trim().toLowerCase()));
  if (added.length) claims.offers = [...profile.offers, ...added].slice(0, MAX_OFFERS);
  const earned = badgesFor(claims, profile);
  if (earned.length) {
    const have = new Set(profile.badges.map((b) => b.trim().toLowerCase()));
    // "Licensed & Insured" replaces a lone "Licensed" or "Insured" rather than standing beside it.
    const replaced = earned.includes("Licensed & Insured") ? new Set(["licensed", "insured"]) : new Set<string>();
    const kept = profile.badges.filter((b) => !replaced.has(b.trim().toLowerCase()));
    claims.badges = [...kept, ...earned.filter((b) => !have.has(b.toLowerCase()))].slice(0, MAX_BADGES);
  }
  return Object.keys(claims).length ? claims : null;
}

/**
 * The strengths to save: the ones the contractor kept (all of them when none
 * were shown), made to fit the profile's rules. The website reading allows
 * longer phrases than the profile, and a phrase it stored must never make the
 * contractor's own save fail on a field they cannot see.
 */
export function keptStrengths(current: readonly string[], keep: readonly string[] | null): string[] {
  const kept = keep === null ? current : current.filter((usp) => keep.includes(usp));
  const fitted = kept.map((usp) => truncate(usp.replace(/[<>]/g, "").replace(/\s+/g, " ").trim(), LIMITS.usp)).filter(Boolean);
  return [...new Set(fitted)].slice(0, LIMITS.usps);
}

/**
 * Removes the website reviews the contractor did not keep. Reviews they typed
 * or imported elsewhere are never touched. Written under a row lock, like the
 * claims, so a settings save at the same moment is not overwritten.
 */
export async function keepWebsiteReviews(businessId: string, keep: readonly string[]): Promise<void> {
  const db = await getDb();
  const wanted = new Set(keep);
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ profile: schema.businesses.profile }).from(schema.businesses).where(eq(schema.businesses.id, businessId)).for("update");
    if (!row) return;
    const reviews = row.profile.reviews.filter((review) => review.source !== "website" || wanted.has(review.text));
    if (reviews.length === row.profile.reviews.length) return;
    await tx
      .update(schema.businesses)
      .set({ profile: { ...row.profile, reviews }, updatedAt: new Date() })
      .where(eq(schema.businesses.id, businessId));
  });
}

// ───────────────────────────── photos ─────────────────────────────

const MAX_LISTED_PHOTOS = 120;

/** Work photos newest first, with the stage the background check found. */
export async function setupPhotos(businessId: string): Promise<SetupPhotos> {
  const [assets, job] = await Promise.all([listAssets(businessId, "work_photo", { limit: MAX_LISTED_PHOTOS }), latestJob(businessId, "assets.analyze_photos")]);
  const photos: SetupPhoto[] = assets.map((asset) => ({
    id: asset.id,
    url: assetPath(asset),
    thumbUrl: assetPath(asset, "thumb"),
    stage: asset.analysis?.stage ?? null,
    caption: asset.analysis?.caption ?? "",
    hasPeople: asset.analysis?.hasPeople ?? false,
  }));
  return { photos, analyzing: job !== null && (job.status === "queued" || job.status === "running") };
}
