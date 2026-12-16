import { z } from "zod";
import type { ClaimKey } from "@/components/onboarding/types";
import { firstName } from "@/lib/format";
import { getBusiness } from "@/server/businesses/service";
import { appRoute } from "@/server/http/route";
import { confirmedClaims, keepWebsiteReviews, keptStrengths, markStepDone, onboardingStatus } from "@/server/onboarding/progress";
import { confirmSuggestions, dismissSuggestions } from "@/server/onboarding/suggestions";
import { saveProfileSection, sectionData } from "@/server/settings/profile";

export const dynamic = "force-dynamic";

// Lengths only: the content rules (phone, ZIP, state, website) are the Business settings rules, applied on save.
const text = (max: number) => z.string({ error: "Enter text here." }).max(max * 2, { error: "That is too long." });

const claimKey = z.custom<ClaimKey>((value) => typeof value === "string" && /^(licensed|insured|freeEstimates|emergencyService|licenseNumber|yearsInBusiness|rating|offer-\d{1,2})$/.test(value), {
  error: "Unknown claim.",
});

const body = z.strictObject({
  facts: z.strictObject({
    name: text(120),
    websiteUrl: text(300),
    phone: text(40),
    email: text(254),
    addressLine: text(120),
    city: text(80),
    region: text(4),
    postalCode: text(10),
    serviceAreas: z.array(text(60), { error: "Service areas must be a list." }).max(60, { error: "List up to 30 areas." }),
    about: text(1200),
  }),
  acceptClaims: z.array(claimKey).max(20).nullable(),
  keepReviews: z.array(text(2000)).max(40).nullable(),
  keepStrengths: z.array(text(200)).max(20).nullable(),
});

/**
 * Saves the website step: the profile facts as the contractor corrected them,
 * and their verdict on each claim the website made. Claims they did not tick
 * never reach the profile; strengths and website reviews they untick are removed.
 */
export const POST = appRoute({ body, limit: { name: "onboarding-website", limit: 30, windowMs: 10 * 60_000 } }, async ({ business, user, body }) => {
  const current = sectionData(business).business;
  // Every business gets the owner's first name at sign-up; it can only be empty if it was cleared since.
  const ownerName = current.ownerName || firstName(user.name);
  await saveProfileSection(business.id, "business", { ...current, ...body.facts, ownerName, usps: keptStrengths(current.usps, body.keepStrengths) });
  if (body.keepReviews) await keepWebsiteReviews(business.id, body.keepReviews);

  const saved = (await getBusiness(business.id)) ?? business;
  const suggestions = saved.onboarding.suggestions;
  if (suggestions) {
    const claims = body.acceptClaims ? confirmedClaims(suggestions, body.acceptClaims, saved.profile) : null;
    if (claims) await confirmSuggestions(business.id, claims);
    else await dismissSuggestions(business.id);
  }
  await markStepDone(business.id, "website");
  return onboardingStatus((await getBusiness(business.id)) ?? saved);
});
