import sharp from "sharp";
import { publicRoute } from "@/server/http/route";
import { badRequest, notFound, tooLarge } from "@/server/http/errors";
import { leadByToken } from "@/server/leads/view";
import { listLeadPhotos } from "@/server/leads/photos";
import { saveImageAsset } from "@/server/media/assets";
import { track } from "@/server/analytics/events";

export const dynamic = "force-dynamic";

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_PHOTOS = 8;

/** Adds a photo to a request that was already submitted (from the estimate page or email). */
export const POST = publicRoute<undefined, undefined, { token: string }>({ limit: { name: "lead-photo", limit: 40, windowMs: 10 * 60_000 } }, async ({ params, req }) => {
  const found = await leadByToken(params.token);
  if (!found) throw notFound();
  const { lead, business } = found;
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) throw badRequest("Choose a photo to upload.");
  if (file.size > MAX_BYTES) throw tooLarge("That photo is too large. Please use one under 12 MB.");
  if ((await listLeadPhotos(lead)).length >= MAX_PHOTOS) throw badRequest(`You can attach up to ${MAX_PHOTOS} photos.`);

  const data = Buffer.from(await file.arrayBuffer());
  const asset = await saveImageAsset({ businessId: business.id, kind: "lead_photo", visibility: "private", data, originalName: file.name, leadId: lead.id });
  // The stored photo is private, so the uploader gets a small inline preview instead of a URL.
  const preview = await sharp(data, { failOn: "none" }).rotate().resize({ width: 240, height: 240, fit: "cover" }).jpeg({ quality: 70 }).toBuffer();
  await track({ businessId: business.id, type: "photo_upload", leadId: lead.id, meta: { after: "submit" } });
  return { id: asset.id, thumbUrl: `data:image/jpeg;base64,${preview.toString("base64")}` };
});
