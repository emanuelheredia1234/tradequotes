import { notFound } from "@/server/http/errors";
import { appRoute } from "@/server/http/route";
import { cancelPost, getPostView } from "@/server/social/publish";

export const dynamic = "force-dynamic";

/**
 * Cancels a scheduled post. Platforms the provider is already publishing to
 * cannot be stopped; they are listed in `tooLateFor` and keep going.
 */
export const POST = appRoute<undefined, undefined, { id: string }>({ limit: { name: "posts-cancel", limit: 30, windowMs: 60_000 } }, async ({ business, params }) => {
  const result = await cancelPost(business, params.id);
  const post = await getPostView(business.id, params.id);
  if (!post) throw notFound("That post was not found.");
  return { ...result, post };
});
