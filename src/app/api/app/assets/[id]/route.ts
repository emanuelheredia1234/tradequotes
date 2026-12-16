import { z } from "zod";
import type { Asset } from "@/server/db/schema";
import { conflict, notFound } from "@/server/http/errors";
import { appRoute } from "@/server/http/route";
import { LIBRARY_KINDS, assetSummary, deleteAsset, getAsset, updateAsset } from "@/server/media/assets";

export const dynamic = "force-dynamic";

type AssetParams = { id: string };

const patchSchema = z.strictObject({
  sort: z.int().min(0).max(100_000).optional(),
  archived: z.boolean().optional(),
  analysis: z
    .strictObject({
      stage: z.enum(["before", "after", "progress", "team", "other"]).optional(),
      serviceKey: z.string().min(1).max(80).nullable().optional(),
      pairId: z.string().min(1).max(40).nullable().optional(),
      caption: z.string().trim().max(300, { error: "Keep the caption under 300 characters." }).optional(),
    })
    .optional(),
});

/** The caller's own library asset. Another business's id answers exactly like an unknown one. */
async function ownLibraryAsset(id: string, businessId: string): Promise<Asset> {
  const asset = await getAsset(id);
  if (!asset || asset.businessId !== businessId) throw notFound();
  // Rendered ads and customer photos are referenced by ads and quote requests; removing them here would leave those broken.
  if (!LIBRARY_KINDS.includes(asset.kind)) throw conflict("This file belongs to an ad or a quote request and cannot be changed here.");
  return asset;
}

export const PATCH = appRoute<z.infer<typeof patchSchema>, undefined, AssetParams>({ body: patchSchema }, async ({ params, body, business }) => {
  const asset = await updateAsset(await ownLibraryAsset(params.id, business.id), body);
  return { asset: { ...assetSummary(asset), sort: asset.sort, archived: asset.archivedAt !== null, analysis: asset.analysis } };
});

export const DELETE = appRoute<undefined, undefined, AssetParams>({}, async ({ params, business }) => {
  await deleteAsset(await ownLibraryAsset(params.id, business.id));
});
