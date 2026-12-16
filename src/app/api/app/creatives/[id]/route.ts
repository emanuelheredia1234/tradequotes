import { z } from "zod";
import { appRoute } from "@/server/http/route";
import { AD_ACTIONS, adAction, adDetail, adTextSchema, updateAdText, type AdAction, type AdTextPatch } from "@/server/campaigns/dashboard";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** New words and "make it again" both re-render the ad, the heaviest work this server does; shared per business. */
const RENDER_LIMIT = { name: "creatives-render-business", limit: 300, windowMs: 60 * 60_000 };

const actionSchema = z.strictObject({ action: z.enum(AD_ACTIONS, { error: "Unknown action." }) });

/** One ad, polled while it renders and while its posts go out. */
export const GET = appRoute<undefined, undefined, Params>({ limit: { name: "creatives-read", limit: 240, windowMs: 60_000 } }, async ({ business, params }) => ({
  ad: await adDetail(business, params.id),
}));

/** New words for the ad and its post. Claims the business has not confirmed are refused; new words on the picture re-render it. */
export const PATCH = appRoute<AdTextPatch, undefined, Params>({ body: adTextSchema, limit: { name: "creatives-edit", limit: 60, windowMs: 60_000 }, perBusiness: RENDER_LIMIT }, async ({ business, params, body }) => ({
  ad: await updateAdText(business, params.id, body),
}));

/** Approve, archive, restore or make the ad again. */
export const POST = appRoute<{ action: AdAction }, undefined, Params>({ body: actionSchema, limit: { name: "creatives-action", limit: 60, windowMs: 60_000 }, perBusiness: RENDER_LIMIT }, async ({ business, params, body }) => ({
  ad: await adAction(business, params.id, body.action),
}));
