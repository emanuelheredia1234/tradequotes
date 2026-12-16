import type { Metadata } from "next";
import { SetupFrame, StepFooter, StepHeader } from "@/components/onboarding/setup-frame";
import { MarkStepLink } from "@/components/onboarding/step-actions";
import { nextSetupPath, previousSetupPath } from "@/components/onboarding/types";
import { BrandForm } from "@/components/settings/brand-form";
import { FONT_PAIR_IDS } from "@/lib/dto/settings";
import { requireBusiness } from "@/server/auth/current";
import { logoPath } from "@/server/businesses/public";
import { FONT_PAIRS } from "@/server/creative/fonts";
import { setupProgress } from "@/server/onboarding/progress";
import { fontSamples, sectionData } from "@/server/settings/profile";
import { getPack } from "@/server/trades";

export const metadata: Metadata = { title: "Your brand" };
export const dynamic = "force-dynamic";

export default async function BrandStepPage() {
  const { business } = await requireBusiness("/app/onboarding/brand");
  const [progress, url] = await Promise.all([setupProgress(business), logoPath(business)]);
  const samples = fontSamples(business.name, business.brand.tagline || getPack(business.tradeId).name);
  const fonts = FONT_PAIR_IDS.map((id) => ({ id, label: FONT_PAIRS[id].label, sample: samples[id] }));
  const next = nextSetupPath("brand");
  return (
    <SetupFrame current="brand" progress={progress}>
      <StepHeader
        step="brand"
        title="Make the ads look like you"
        description="Your logo, colours and fonts go on every ad and on your quote page. The preview is a real ad, drawn as you change things."
      />
      <BrandForm initial={sectionData(business).brand} logo={business.logoAssetId && url ? { id: business.logoAssetId, url } : null} fonts={fonts} />
      <StepFooter back={previousSetupPath("brand")}>
        <MarkStepLink step="brand" href={next}>
          Continue
        </MarkStepLink>
      </StepFooter>
    </SetupFrame>
  );
}
