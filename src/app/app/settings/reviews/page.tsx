import type { Metadata } from "next";
import { DateTime } from "luxon";
import { ReviewsForm } from "@/components/settings/reviews-form";
import { requireBusiness } from "@/server/auth/current";
import { sectionData } from "@/server/settings/profile";

export const metadata: Metadata = { title: "Reviews and offers" };
export const dynamic = "force-dynamic";

export default async function ReviewsSettingsPage() {
  const { business } = await requireBusiness("/app/settings/reviews");
  const data = sectionData(business);
  // Offers end at the close of their last day where the business is, not where the browser is.
  const today = DateTime.now().setZone(business.timezone).toISODate() ?? new Date().toISOString().slice(0, 10);
  return <ReviewsForm reviews={data.reviews} offers={data.offers} today={today} />;
}
