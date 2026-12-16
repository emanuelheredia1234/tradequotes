import type { Metadata } from "next";
import { BusinessForm } from "@/components/settings/business-form";
import { TIMEZONES } from "@/lib/defaults";
import { requireBusiness } from "@/server/auth/current";
import { setupGaps } from "@/server/businesses/service";
import { sectionData } from "@/server/settings/profile";
import { listPacks } from "@/server/trades";

export const metadata: Metadata = { title: "Business" };
export const dynamic = "force-dynamic";

export default async function BusinessSettingsPage() {
  const { business } = await requireBusiness("/app/settings/business");
  const trades = listPacks().map((pack) => ({ id: pack.id, name: pack.name, trustBadges: pack.trustBadges }));
  return <BusinessForm initial={sectionData(business).business} trades={trades} timezones={TIMEZONES} gaps={setupGaps(business)} />;
}
