import { z } from "zod";
import { updateBusiness } from "@/server/businesses/service";
import { badRequest } from "@/server/http/errors";
import { appRoute } from "@/server/http/route";
import { enqueue } from "@/server/jobs/queue";
import { assetSummary, readUpload, saveImageAsset } from "@/server/media/assets";

export const dynamic = "force-dynamic";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const kindSchema = z.enum(["work_photo", "logo"]);

/** Uploads one work photo or the logo (multipart fields: `file`, `kind`). The client sends one request per file. */
export const POST = appRoute({ limit: { name: "asset-upload", limit: 240, windowMs: 10 * 60_000 } }, async ({ req, business }) => {
  const { fields, file } = await readUpload(req, MAX_FILE_BYTES);
  const kind = kindSchema.safeParse(fields.get("kind"));
  if (!kind.success) throw badRequest("Choose whether this is a work photo or your logo.", { kind: "Must be work_photo or logo." });

  // Both are public: work photos appear on the quote page and in ads, the logo on everything the customer sees.
  const asset = await saveImageAsset({ businessId: business.id, kind: kind.data, visibility: "public", data: file.data, originalName: file.name });

  if (kind.data === "logo") {
    await updateBusiness(business.id, { logoAssetId: asset.id });
  } else {
    // One delayed, deduplicated job tags a whole burst of uploads together (an empty list means "every untagged photo").
    await enqueue("assets.analyze_photos", { businessId: business.id, assetIds: [] }, { dedupeKey: `analyze:${business.id}`, delayMs: 5000, businessId: business.id });
  }
  return { asset: assetSummary(asset) };
});
