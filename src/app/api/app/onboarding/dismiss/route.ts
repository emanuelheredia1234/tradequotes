import { z } from "zod";
import { getBusiness } from "@/server/businesses/service";
import { appRoute } from "@/server/http/route";
import { setChecklistDismissed, setupProgress } from "@/server/onboarding/progress";

export const dynamic = "force-dynamic";

const body = z.strictObject({ dismissed: z.boolean({ error: "Say whether to hide the checklist." }) });

/** Hides the setup checklist on the overview, or brings it back. */
export const POST = appRoute({ body, limit: { name: "onboarding-step", limit: 120, windowMs: 10 * 60_000 } }, async ({ business, body }) => {
  await setChecklistDismissed(business.id, body.dismissed);
  return { progress: await setupProgress((await getBusiness(business.id)) ?? business) };
});
