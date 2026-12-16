import { z } from "zod";
import { OVERVIEW_RANGES, type OverviewRange } from "@/components/overview/types";
import { appRoute } from "@/server/http/route";
import { performance } from "@/server/overview/performance";

export const dynamic = "force-dynamic";

const query = z.strictObject({
  days: z
    .enum(OVERVIEW_RANGES.map(String) as [string, ...string[]], { error: "Choose 7, 30 or 90 days." })
    .default("30")
    .transform((v) => Number(v) as OverviewRange),
});

/** The overview's numbers for another period (7, 30 or 90 days), switched without reloading the page. */
export const GET = appRoute({ query, limit: { name: "overview-read", limit: 120, windowMs: 60_000 } }, async ({ business, query }) => ({
  performance: await performance(business, query.days),
}));
