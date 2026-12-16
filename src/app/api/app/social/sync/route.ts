import { appRoute } from "@/server/http/route";
import { socialOverview } from "@/server/social/view";

export const dynamic = "force-dynamic";

/** Reads the connected accounts from the provider now (after the contractor returns from the connect page). */
export const POST = appRoute({ limit: { name: "social-sync", limit: 20, windowMs: 60_000 } }, async ({ business }) => {
  return socialOverview(business, { sync: "force" });
});
