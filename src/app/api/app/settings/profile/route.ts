import { z } from "zod";
import { appRoute } from "@/server/http/route";
import { PROFILE_SECTIONS, saveProfileSection } from "@/server/settings/profile";

export const dynamic = "force-dynamic";

// The section's own rules are applied by saveProfileSection, which reports field errors relative to `data`.
const body = z.strictObject({
  section: z.enum(PROFILE_SECTIONS as [string, ...string[]], { error: "Unknown settings section." }).transform((v) => v as (typeof PROFILE_SECTIONS)[number]),
  data: z.unknown(),
});

/** Saves one settings section of the signed-in contractor's business and answers with it as stored. */
export const PATCH = appRoute({ body, limit: { name: "settings-profile", limit: 120, windowMs: 10 * 60_000 } }, async ({ body, business }) => {
  const saved = await saveProfileSection(business.id, body.section, body.data);
  return { ...saved };
});
