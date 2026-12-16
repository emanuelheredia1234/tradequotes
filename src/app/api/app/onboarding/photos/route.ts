import { appRoute } from "@/server/http/route";
import { setupPhotos } from "@/server/onboarding/progress";

export const dynamic = "force-dynamic";

/** The work photos with what the background check found so far; polled while uploads are being looked at. */
export const GET = appRoute({ limit: { name: "onboarding-read", limit: 240, windowMs: 60_000 } }, async ({ business }) => setupPhotos(business.id));
