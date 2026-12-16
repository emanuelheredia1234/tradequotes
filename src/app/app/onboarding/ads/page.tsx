import type { Metadata } from "next";
import { AdsStep } from "@/components/onboarding/ads-step";
import { SetupFrame, StepHeader } from "@/components/onboarding/setup-frame";
import { nextSetupPath, previousSetupPath } from "@/components/onboarding/types";
import { requireBusiness } from "@/server/auth/current";
import { adsOverview } from "@/server/campaigns/dashboard";
import { setupProgress } from "@/server/onboarding/progress";

export const metadata: Metadata = { title: "Your first ads" };
export const dynamic = "force-dynamic";

export default async function AdsStepPage() {
  const { business } = await requireBusiness("/app/onboarding/ads");
  const [progress, overview] = await Promise.all([setupProgress(business), adsOverview(business)]);
  return (
    <SetupFrame current="ads" progress={progress}>
      <StepHeader step="ads" title="Make your first ads" description="Everything you set up comes together here: your photos, brand and quote page, turned into ads ready to post." />
      <AdsStep
        campaign={overview.campaigns[0] ?? null}
        photoCount={overview.photoCount}
        videoAvailable={overview.videoAvailable}
        back={previousSetupPath("ads")}
        next={nextSetupPath("ads")}
      />
    </SetupFrame>
  );
}
