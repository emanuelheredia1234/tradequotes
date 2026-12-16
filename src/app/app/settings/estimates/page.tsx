import type { Metadata } from "next";
import { EstimatesForm } from "@/components/settings-ops/estimates-form";
import { SectionIntro } from "@/components/settings-ops/section-intro";
import { requireBusiness } from "@/server/auth/current";
import { timezoneLabel } from "@/server/settings/operations";

export const metadata: Metadata = { title: "Estimates" };
export const dynamic = "force-dynamic";

export default async function EstimatesSettingsPage() {
  const { business } = await requireBusiness("/app/settings/estimates");
  return (
    <div className="max-w-3xl">
      <SectionIntro title="Estimates">How instant estimates reach your customers, and how they are reminded afterwards.</SectionIntro>
      <EstimatesForm estimate={business.settings.estimate} followUps={business.settings.followUps} timezoneLabel={timezoneLabel(business.timezone)} />
    </div>
  );
}
