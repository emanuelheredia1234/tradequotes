import { notFound } from "@/server/http/errors";
import { appRoute } from "@/server/http/route";
import { getPostView, retryPost } from "@/server/social/publish";

export const dynamic = "force-dynamic";

/** Tries the failed platforms of a post again. Platforms whose outcome is unknown are left for the contractor to check. */
export const POST = appRoute<undefined, undefined, { id: string }>({ limit: { name: "posts-retry", limit: 30, windowMs: 60_000 } }, async ({ business, params }) => {
  const result = await retryPost(business, params.id);
  const post = await getPostView(business.id, params.id);
  if (!post) throw notFound("That post was not found.");
  return { ...result, post };
});
