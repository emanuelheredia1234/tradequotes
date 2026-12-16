import type { Metadata } from "next";
import { PhotosStep } from "@/components/onboarding/photos-step";
import { SetupFrame, StepHeader } from "@/components/onboarding/setup-frame";
import { nextSetupPath, previousSetupPath } from "@/components/onboarding/types";
import { requireBusiness } from "@/server/auth/current";
import { setupPhotos, setupProgress } from "@/server/onboarding/progress";

export const metadata: Metadata = { title: "Photos of your work" };
export const dynamic = "force-dynamic";

export default async function PhotosStepPage() {
  const { business } = await requireBusiness("/app/onboarding/photos");
  const [progress, photos] = await Promise.all([setupProgress(business), setupPhotos(business.id)]);
  return (
    <SetupFrame current="photos" progress={progress}>
      <StepHeader
        step="photos"
        title="Add photos of your work"
        description="Your ads are made from your own photos of real jobs. Straight from your phone is fine. Each photo is sorted into before, in progress or finished."
      />
      <PhotosStep initial={photos} back={previousSetupPath("photos")} next={nextSetupPath("photos")} />
    </SetupFrame>
  );
}
