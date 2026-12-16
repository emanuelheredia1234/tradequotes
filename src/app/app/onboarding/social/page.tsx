import type { Metadata } from "next";
import { SetupFrame, StepHeader } from "@/components/onboarding/setup-frame";
import { SocialStep } from "@/components/onboarding/social-step";
import { nextSetupPath, previousSetupPath } from "@/components/onboarding/types";
import { requireBusiness } from "@/server/auth/current";
import { socialConfig } from "@/server/env";
import { setupProgress } from "@/server/onboarding/progress";

export const metadata: Metadata = { title: "Social accounts" };
export const dynamic = "force-dynamic";

export default async function SocialStepPage() {
  const { business } = await requireBusiness("/app/onboarding/social");
  const progress = await setupProgress(business);
  return (
    <SetupFrame current="social" progress={progress}>
      <StepHeader step="social" title="Connect your social accounts" description="Connect the accounts you already use and your ads can be posted to all of them in one go. You can also do this later." />
      <SocialStep live={socialConfig().live} accounts={business.social.accounts} back={previousSetupPath("social")} next={nextSetupPath("social")} />
    </SetupFrame>
  );
}
