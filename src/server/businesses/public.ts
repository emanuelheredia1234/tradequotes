import "server-only";
import type { PublicBusiness, PublicService, QuoteFormConfig } from "@/lib/api";
import { APP_NAME } from "@/lib/defaults";
import { normalizeHex } from "@/lib/color";
import type { Business, Service } from "../db/schema";
import { assetPath, getAsset, listAssets } from "../media/assets";
import { getPack } from "../trades";
import { activeServices, advertisedBadges, licenseLine } from "./service";

/** Path of the business logo, or null when none was uploaded. */
export async function logoPath(business: Pick<Business, "logoAssetId" | "id">): Promise<string | null> {
  if (!business.logoAssetId) return null;
  const asset = await getAsset(business.logoAssetId);
  return asset && asset.businessId === business.id ? assetPath(asset) : null;
}

/** The subset of a business that public pages are allowed to show. */
export async function publicBusiness(business: Business, opts: { photos?: number } = {}): Promise<PublicBusiness> {
  const pack = getPack(business.tradeId);
  const photoLimit = opts.photos ?? 6;
  const photos = photoLimit > 0 ? await listAssets(business.id, ["work_photo"], { limit: 24 }) : [];
  // Finished-work photos first, best quality first; "before" shots are not flattering without their pair.
  const ranked = photos
    .filter((p) => p.analysis?.stage !== "before")
    .sort((a, b) => (b.analysis?.quality ?? 3) - (a.analysis?.quality ?? 3))
    .slice(0, photoLimit);
  const rating = business.profile.rating && business.profile.rating.value >= 4 ? business.profile.rating : null;
  return {
    name: business.name,
    slug: business.slug,
    tradeName: pack.name,
    customerNoun: pack.customerNoun,
    ownerName: business.profile.ownerName,
    phone: business.phone,
    city: business.city,
    region: business.region,
    logoUrl: await logoPath(business),
    colors: {
      primary: normalizeHex(business.brand.colors.primary, "#16324f"),
      accent: normalizeHex(business.brand.colors.accent, "#f97316"),
      ink: normalizeHex(business.brand.colors.ink, "#0b1220"),
      paper: normalizeHex(business.brand.colors.paper, "#f8f6f1"),
    },
    tagline: business.brand.tagline,
    about: business.profile.about,
    badges: advertisedBadges(business).slice(0, 4),
    rating,
    reviews: business.profile.reviews.filter((r) => r.rating >= 4 && r.text.trim().length > 20).slice(0, 3),
    licenseLine: licenseLine(business),
    freeEstimates: business.profile.freeEstimates,
    emergencyService: business.profile.emergencyService,
    photos: ranked.map((p) => ({ url: assetPath(p), thumbUrl: assetPath(p, "thumb"), caption: p.analysis?.caption ?? "" })),
  };
}

export function publicService(service: Service): PublicService {
  return { key: service.key, name: service.name, description: service.description, urgent: service.urgent, questions: service.questions };
}

/**
 * Sentence shown above the submit button. It names the contractor as the
 * sender and this product as the tool, which is what makes the follow-up
 * emails consented to.
 */
export function consentText(business: Pick<Business, "name">): string {
  return `By tapping "Get my estimate" you agree that ${business.name} may email you this estimate and follow-ups about it, and may call you about this request if you gave a phone number. Unsubscribe from emails any time. Sent for ${business.name} by ${APP_NAME}.`;
}

export async function quoteFormConfig(business: Business): Promise<QuoteFormConfig> {
  const services = await activeServices(business.id);
  const pack = getPack(business.tradeId);
  const form = business.settings.form;
  return {
    business: await publicBusiness(business),
    services: services.map(publicService),
    headline: form.headline.trim() || `Get a price range for your ${pack.customerNoun === "contractor" ? "project" : pack.name.toLowerCase() + " project"} in about a minute`,
    subhead: form.subhead.trim() || (business.profile.freeEstimates ? "Free estimate. No obligation." : "Answer a few quick questions. No obligation."),
    requirePhone: form.requirePhone,
    consentText: consentText(business),
    showGallery: form.showGallery,
    showReviews: form.showReviews,
    bookingEnabled: business.settings.booking.enabled,
  };
}
