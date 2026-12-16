import { appRoute } from "@/server/http/route";
import { publishOptions } from "@/server/campaigns/dashboard";

export const dynamic = "force-dynamic";

/** Where this ad can be posted, the exact text each platform would get, and a suggested time. */
export const GET = appRoute<undefined, undefined, { id: string }>({ limit: { name: "creatives-publish-options", limit: 60, windowMs: 60_000 } }, async ({ business, params }) => ({ options: await publishOptions(business, params.id) }));
