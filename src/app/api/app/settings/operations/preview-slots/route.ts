import { appRoute } from "@/server/http/route";
import { bookingSettingsSchema, previewSlots } from "@/server/settings/operations";

export const dynamic = "force-dynamic";

/** The arrival windows customers would see with these (unsaved) booking settings. */
export const POST = appRoute({ body: bookingSettingsSchema, limit: { name: "slot-preview", limit: 300, windowMs: 60_000 } }, async ({ business, body }) => ({
  preview: await previewSlots(business, body),
}));
