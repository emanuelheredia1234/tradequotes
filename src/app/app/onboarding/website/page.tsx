import type { Metadata } from "next";
import { SetupFrame, StepHeader } from "@/components/onboarding/setup-frame";
import { nextSetupPath } from "@/components/onboarding/types";
import { WebsiteStep } from "@/components/onboarding/website-step";
import { requireBusiness } from "@/server/auth/current";
import { onboardingStatus, websiteFindings } from "@/server/onboarding/progress";

export const metadata: Metadata = { title: "Your website" };
export const dynamic = "force-dynamic";

export default async function WebsiteStepPage() {
  const { business } = await requireBusiness("/app/onboarding/website");
  const [status, findings] = await Promise.all([onboardingStatus(business), websiteFindings(business)]);
  return (
    <SetupFrame current="website" progress={status.progress}>
      <StepHeader step="website" title="Start with your website" description="Most of your profile is already on your website. We read it so you do not have to type it all again." />
      <WebsiteStep scan={status.website} findings={findings} next={nextSetupPath("website")} />
    </SetupFrame>
  );
}
