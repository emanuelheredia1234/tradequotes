import { z } from "zod";
import { getBusiness } from "@/server/businesses/service";
import { badRequest } from "@/server/http/errors";
import { appRoute } from "@/server/http/route";
import { onboardingStatus } from "@/server/onboarding/progress";
import { saveProfileSection, sectionData } from "@/server/settings/profile";

export const dynamic = "force-dynamic";

const text = (max: number) => z.string({ error: "Enter text here." }).max(max * 2, { error: "That is too long." });

const body = z.strictObject({
  phone: text(40),
  addressLine: text(120),
  city: text(80),
  region: text(4),
  postalCode: text(10),
  ownerName: text(40),
});

const REQUIRED: Record<keyof z.infer<typeof body>, string> = {
  phone: "Enter the phone number customers can call.",
  addressLine: "Enter your street address or PO box.",
  city: "Enter the city.",
  region: "Choose a state.",
  postalCode: "Enter a 5-digit ZIP code, like 43215.",
  ownerName: "Enter the first name that signs your emails.",
};

/**
 * The details estimate emails cannot go out without: a phone number, the
 * postal address the law requires at the bottom of them, and the name that
 * signs them. All are required here, unlike on the settings page.
 */
export const POST = appRoute({ body, limit: { name: "onboarding-details", limit: 30, windowMs: 10 * 60_000 } }, async ({ business, body }) => {
  const missing = Object.fromEntries(Object.entries(REQUIRED).filter(([key]) => !body[key as keyof typeof body].trim()));
  if (Object.keys(missing).length) throw badRequest("Please fill in the highlighted fields.", missing);
  await saveProfileSection(business.id, "business", { ...sectionData(business).business, ...body });
  return onboardingStatus((await getBusiness(business.id)) ?? business);
});
