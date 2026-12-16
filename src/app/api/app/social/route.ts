import { appRoute } from "@/server/http/route";
import { socialOverview } from "@/server/social/view";

export const dynamic = "force-dynamic";

/** Connected accounts, destinations, profile links and where each kind of ad can go. Re-reads the provider when our copy is over a minute old. */
export const GET = appRoute({ limit: { name: "social-read", limit: 120, windowMs: 60_000 } }, async ({ business }) => {
  return socialOverview(business, { sync: "if_stale" });
});
