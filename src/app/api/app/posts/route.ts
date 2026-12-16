import { z } from "zod";
import type { SocialPlatform } from "@/lib/types";
import { appRoute } from "@/server/http/route";
import { createPost, listPosts } from "@/server/social/publish";
import { isSocialPlatform } from "@/server/social/types";

export const dynamic = "force-dynamic";

const instant = z.iso.datetime({ offset: true, error: "Use an ISO date and time." });

const query = z.object({
  from: instant.optional(),
  to: instant.optional(),
});

const body = z.strictObject({
  creativeId: z.string().trim().min(1, { error: "Choose an ad to post." }).max(64),
  platforms: z
    .array(z.custom<SocialPlatform>(isSocialPlatform, { error: "Choose a supported platform." }))
    .min(1, { error: "Choose at least one place to post." })
    .max(10),
  caption: z.string().max(5000, { error: "The caption is too long." }).nullish(),
  /** Null or absent posts now. */
  scheduledAt: instant.nullish(),
});

/** The business's posts going out (or gone out) between `from` (inclusive) and `to` (exclusive). */
export const GET = appRoute({ query, limit: { name: "posts-read", limit: 120, windowMs: 60_000 } }, async ({ business, query }) => {
  const posts = await listPosts(business, { from: query.from ? new Date(query.from) : null, to: query.to ? new Date(query.to) : null });
  return { posts };
});

/** Schedules an ad for the chosen platforms, or posts it now. */
export const POST = appRoute({ body, limit: { name: "posts-create", limit: 60, windowMs: 10 * 60_000 } }, async ({ business, body }) => {
  const post = await createPost(business, {
    creativeId: body.creativeId,
    platforms: body.platforms,
    caption: body.caption ?? null,
    scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : null,
  });
  return { post };
});
