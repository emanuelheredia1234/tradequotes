import { redirect } from "next/navigation";
import { setupStepPath } from "@/components/onboarding/types";
import { requireBusiness } from "@/server/auth/current";
import { setupProgress } from "@/server/onboarding/progress";

export const dynamic = "force-dynamic";

/** Setup resumes where the contractor left off: the first step that still needs doing. */
export default async function OnboardingPage() {
  const { business } = await requireBusiness("/app/onboarding");
  const progress = await setupProgress(business);
  redirect(setupStepPath(progress.nextStep ?? "done"));
}
