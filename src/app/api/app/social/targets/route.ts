import { z } from "zod";
import { appRoute } from "@/server/http/route";
import { listTargets, setTargets } from "@/server/social/accounts";
import { socialOverview, viaProvider } from "@/server/social/view";

export const dynamic = "force-dynamic";

/** Provider ids are opaque; the length cap only keeps junk out. Null clears the choice. */
const id = z.string().trim().min(1, { error: "Choose one from the list." }).max(300).nullable().optional();

const body = z.strictObject({
  facebookPageId: id,
  linkedinPageId: id,
  pinterestBoardId: id,
  googleBusinessLocationId: id,
});

/** Facebook Pages, LinkedIn Pages, Pinterest boards and Google Business locations to choose from. */
export const GET = appRoute({ limit: { name: "social-targets", limit: 60, windowMs: 60_000 } }, async ({ business }) => {
  return { choices: await viaProvider(() => listTargets(business)) };
});

/** Stores the chosen destinations after checking them against the provider's lists. */
export const PUT = appRoute({ body, limit: { name: "social-targets-save", limit: 30, windowMs: 60_000 } }, async ({ business, body }) => {
  await viaProvider(() => setTargets(business, body));
  return socialOverview(business, { sync: "never" });
});
