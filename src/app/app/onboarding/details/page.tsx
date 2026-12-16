import type { Metadata } from "next";
import { DetailsStep } from "@/components/onboarding/details-step";
import { SetupFrame, StepHeader } from "@/components/onboarding/setup-frame";
import { nextSetupPath, previousSetupPath } from "@/components/onboarding/types";
import { requireBusiness } from "@/server/auth/current";
import { setupProgress, websiteFacts } from "@/server/onboarding/progress";

export const metadata: Metadata = { title: "Contact details" };
export const dynamic = "force-dynamic";

export default async function DetailsStepPage() {
  const { business } = await requireBusiness("/app/onboarding/details");
  const progress = await setupProgress(business);
  const facts = websiteFacts(business);
  return (
    <SetupFrame current="details" progress={progress}>
      <StepHeader step="details" title="Your contact details" description="Three things every estimate email needs. This is the one step that cannot be skipped." />
      <DetailsStep
        initial={{ phone: facts.phone, addressLine: facts.addressLine, city: facts.city, region: facts.region, postalCode: facts.postalCode, ownerName: business.profile.ownerName }}
        back={previousSetupPath("details")}
        next={nextSetupPath("details")}
      />
    </SetupFrame>
  );
}
