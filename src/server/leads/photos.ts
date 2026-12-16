import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb, schema } from "../db/client";
import type { Asset, Lead } from "../db/schema";

/** Photos the customer attached to a quote request. Private: only the contractor and the estimate model see them. */
export async function listLeadPhotos(lead: Pick<Lead, "id" | "businessId">): Promise<Asset[]> {
  const db = await getDb();
  return db
    .select()
    .from(schema.assets)
    .where(and(eq(schema.assets.businessId, lead.businessId), eq(schema.assets.leadId, lead.id), eq(schema.assets.kind, "lead_photo"), isNull(schema.assets.archivedAt)))
    .orderBy(asc(schema.assets.createdAt));
}
