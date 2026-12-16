import type { Metadata } from "next";
import { SetupFrame, StepFooter, StepHeader } from "@/components/onboarding/setup-frame";
import { PricesStep } from "@/components/onboarding/step-actions";
import { nextSetupPath, previousSetupPath } from "@/components/onboarding/types";
import { requireBusiness } from "@/server/auth/current";
import { setupProgress } from "@/server/onboarding/progress";
import { listPriceBook } from "@/server/services/price-book";
import { getPack } from "@/server/trades";

export const metadata: Metadata = { title: "Your prices" };
export const dynamic = "force-dynamic";

export default async function PricesStepPage() {
  const { business } = await requireBusiness("/app/onboarding/prices");
  const [progress, services] = await Promise.all([setupProgress(business), listPriceBook(business.id)]);
  const next = nextSetupPath("prices");
  return (
    <SetupFrame current="prices" progress={progress}>
      <StepHeader
        step="prices"
        title="Check your prices"
        description={`These are typical starting prices for ${getPack(business.tradeId).name.toLowerCase()} work. Change any of them to what you charge, and switch off what you do not offer.`}
      />
      <p className="mb-5 rounded-(--radius-control) bg-info-soft px-4 py-3 text-sm leading-relaxed text-info">
        When a customer asks for a quote, their instant estimate is worked out from these prices and their answers, shown as a range and confirmed after your visit.
      </p>
      <PricesStep services={services} next={next} />
      <StepFooter back={previousSetupPath("prices")} skip={next} />
    </SetupFrame>
  );
}
