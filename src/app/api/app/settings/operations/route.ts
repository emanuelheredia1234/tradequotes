import { appRoute } from "@/server/http/route";
import { operationsUpdateSchema, updateOperations } from "@/server/settings/operations";

export const dynamic = "force-dynamic";

/** Replaces one section (estimate, followUps or booking) of the business settings. */
export const PATCH = appRoute({ body: operationsUpdateSchema, limit: { name: "settings-write", limit: 60, windowMs: 60_000 } }, async ({ business, body }) => {
  const settings = await updateOperations(business.id, body);
  return { section: body.section, data: settings[body.section] };
});
