import { publicRoute } from "@/server/http/route";
import { badRequest, notFound } from "@/server/http/errors";
import { leadByToken } from "@/server/leads/view";
import { listLeadPhotos } from "@/server/leads/photos";
import { assetPreviewDataUrl, readUpload, saveImageAsset } from "@/server/media/assets";
import { track } from "@/server/analytics/events";

export const dynamic = "force-dynamic";

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_PHOTOS = 8;

/** Adds a photo to a request that was already submitted (from the estimate page or email). */
export const POST = publicRoute<undefined, undefined, { token: string }>({ limit: { name: "lead-photo", limit: 40, windowMs: 10 * 60_000 } }, async ({ params, req }) => {
  const found = await leadByToken(params.token);
  if (!found) throw notFound();
  const { lead, business } = found;
  if ((await listLeadPhotos(lead)).length >= MAX_PHOTOS) throw badRequest(`You can attach up to ${MAX_PHOTOS} photos.`);
  // Size is enforced while the body streams in; `req.formData()` would buffer whatever was sent before any check.
  const { file } = await readUpload(req, MAX_BYTES);

  const asset = await saveImageAsset({ businessId: business.id, kind: "lead_photo", visibility: "private", data: file.data, originalName: file.name, leadId: lead.id });
  await track({ businessId: business.id, type: "photo_upload", leadId: lead.id, meta: { after: "submit" } });
  // The stored photo is private, so the uploader gets a small inline preview, made from the re-encoded copy rather than the raw upload.
  return { id: asset.id, thumbUrl: await assetPreviewDataUrl(asset) };
});
