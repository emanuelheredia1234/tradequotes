import { NextResponse } from "next/server";
import { z } from "zod";
import type { SocialPlatform } from "@/lib/types";
import { appRoute } from "@/server/http/route";
import { connectUrl } from "@/server/social/accounts";
import { isSocialPlatform } from "@/server/social/types";
import { viaProvider } from "@/server/social/view";

export const dynamic = "force-dynamic";

const body = z.strictObject({
  platform: z.custom<SocialPlatform>(isSocialPlatform, { error: "Choose a supported platform." }).optional(),
});

/**
 * A fresh link to the hosted page where the contractor connects accounts.
 * The link is a credential for their profile: minted per click, never stored,
 * and the response must not be cached.
 */
export const POST = appRoute({ body, limit: { name: "social-connect", limit: 20, windowMs: 10 * 60_000 } }, async ({ business, body }) => {
  const url = await viaProvider(() => connectUrl(business, { platform: body.platform }));
  return NextResponse.json({ url }, { headers: { "Cache-Control": "no-store" } });
});
