import "server-only";
import { eq, sql } from "drizzle-orm";
import type { BusinessProfile } from "@/lib/types";
import { getDb, schema } from "../db/client";
import type { Business } from "../db/schema";

/** The profile fields a contractor confirms after their website was read. */
export type ConfirmedClaims = Partial<
  Pick<BusinessProfile, "licensed" | "insured" | "freeEstimates" | "emergencyService" | "licenseNumber" | "yearsInBusiness" | "rating" | "offers" | "badges">
>;

/**
 * Writes the claims the contractor confirmed into their profile and clears the
 * pending suggestions, in one locked transaction so a settings save at the
 * same moment is not overwritten. Fields left out keep their current value;
 * declining a suggestion is simply not including it.
 */
export async function confirmSuggestions(businessId: string, confirmed: ConfirmedClaims): Promise<Business> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(schema.businesses).where(eq(schema.businesses.id, businessId)).for("update");
    if (!row) throw new Error("Business not found");
    const profile: BusinessProfile = { ...row.profile, ...confirmed };
    const [updated] = await tx
      .update(schema.businesses)
      .set({ profile, onboarding: { ...row.onboarding, suggestions: null }, updatedAt: sql`now()` })
      .where(eq(schema.businesses.id, businessId))
      .returning();
    return updated;
  });
}

/** Drops pending suggestions without applying any of them. */
export async function dismissSuggestions(businessId: string): Promise<void> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ onboarding: schema.businesses.onboarding }).from(schema.businesses).where(eq(schema.businesses.id, businessId)).for("update");
    if (!row?.onboarding.suggestions) return;
    await tx.update(schema.businesses).set({ onboarding: { ...row.onboarding, suggestions: null } }).where(eq(schema.businesses.id, businessId));
  });
}
