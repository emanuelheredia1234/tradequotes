import { z } from "zod";
import { getBusiness } from "@/server/businesses/service";
import { appRoute } from "@/server/http/route";
import { markStepDone, onboardingStatus } from "@/server/onboarding/progress";

export const dynamic = "force-dynamic";

/**
 * Brand and prices have nothing in the data that shows they were looked at,
 * so moving past them records it. Every other step is read from the data.
 */
const body = z.strictObject({ step: z.enum(["brand", "pricing"], { error: "Choose a setup step." }) });

export const POST = appRoute({ body, limit: { name: "onboarding-step", limit: 120, windowMs: 10 * 60_000 } }, async ({ business, body }) => {
  await markStepDone(business.id, body.step);
  return onboardingStatus((await getBusiness(business.id)) ?? business);
});
