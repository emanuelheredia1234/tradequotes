import { notFound } from "@/server/http/errors";
import { appRoute } from "@/server/http/route";
import { disconnect } from "@/server/social/accounts";
import { isSocialPlatform } from "@/server/social/types";
import { socialOverview, viaProvider } from "@/server/social/view";

export const dynamic = "force-dynamic";

/** Disconnects one platform from the business's profile. */
export const DELETE = appRoute<undefined, undefined, { platform: string }>(
  { limit: { name: "social-disconnect", limit: 30, windowMs: 60_000 } },
  async ({ business, params }) => {
    const platform = params.platform;
    if (!isSocialPlatform(platform)) throw notFound("That platform is not supported.");
    await viaProvider(() => disconnect(business, platform));
    return socialOverview(business, { sync: "never" });
  },
);
