import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { getDb, schema, type DbOrTx } from "../db/client";
import { appUrl } from "../env";
import { newId, newToken } from "@/lib/ids";
import { slugify } from "@/lib/format";
import { defaultBrand, defaultOnboarding, defaultProfile, defaultSettings, defaultSocial } from "@/lib/defaults";
import { detectTrade, getPack, isKnownTrade, packServiceValues } from "../trades";
import type { Business, Service, User } from "../db/schema";
import type { BrandKit, BusinessProfile, BusinessSettings, OnboardingState, OnboardingStep, SocialState } from "@/lib/types";

export interface NewBusiness {
  name: string;
  websiteUrl?: string | null;
  tradeId?: string | null;
  timezone?: string | null;
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  return code === "23505" || /duplicate key|unique constraint/i.test(String((err as Error)?.message ?? ""));
}

/** Creates a business for a user with a starting price book for its trade. */
export async function createBusiness(user: User, input: NewBusiness): Promise<Business> {
  const db = await getDb();
  const name = input.name.trim().slice(0, 120);
  const tradeId = input.tradeId && isKnownTrade(input.tradeId) ? input.tradeId : (detectTrade(name)[0]?.id ?? "general");
  const baseSlug = slugify(name);

  // The slug is public and unique; on a clash try numbered variants, then a random suffix.
  for (let attempt = 0; attempt < 8; attempt++) {
    const slug = attempt === 0 ? baseSlug : attempt < 6 ? `${baseSlug}-${attempt + 1}` : `${baseSlug}-${newToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
    try {
      return await db.transaction(async (tx) => {
        const [business] = await tx
          .insert(schema.businesses)
          .values({
            id: newId("biz"),
            ownerUserId: user.id,
            slug,
            name,
            websiteUrl: input.websiteUrl?.trim() || null,
            tradeId,
            email: user.email,
            timezone: input.timezone?.trim() || "America/New_York",
            brand: defaultBrand(),
            profile: { ...defaultProfile(), ownerName: user.name.trim().split(/\s+/)[0] ?? "" },
            settings: defaultSettings(),
            onboarding: defaultOnboarding(),
            social: defaultSocial(),
            calendarToken: newToken(24),
          })
          .returning();
        await seedServices(business.id, tradeId, tx);
        return business;
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new Error("Could not find a free address for this business name.");
}

/** Copies a trade pack's services into the business's price book (skipping keys that already exist). */
export async function seedServices(businessId: string, tradeId: string, tx?: DbOrTx): Promise<number> {
  const db = tx ?? (await getDb());
  const pack = getPack(tradeId);
  const existing = await db.select({ key: schema.services.key }).from(schema.services).where(eq(schema.services.businessId, businessId));
  const have = new Set(existing.map((s) => s.key));
  const rows = pack.services
    .filter((s) => !have.has(s.key))
    .map((s, i) => ({ id: newId("svc"), businessId, ...packServiceValues(s, have.size + i) }));
  if (rows.length) await db.insert(schema.services).values(rows);
  return rows.length;
}

export async function getBusiness(id: string): Promise<Business | null> {
  const db = await getDb();
  const [business] = await db.select().from(schema.businesses).where(eq(schema.businesses.id, id));
  return business ?? null;
}

/** The business a user owns (the oldest, should there ever be more than one). */
export async function findBusinessForUser(userId: string): Promise<Business | null> {
  const db = await getDb();
  const [business] = await db.select().from(schema.businesses).where(eq(schema.businesses.ownerUserId, userId)).orderBy(asc(schema.businesses.createdAt)).limit(1);
  return business ?? null;
}

export async function getBusinessBySlug(slug: string): Promise<Business | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)) return null;
  const db = await getDb();
  const [business] = await db.select().from(schema.businesses).where(eq(schema.businesses.slug, slug));
  return business ?? null;
}

export async function activeServices(businessId: string): Promise<Service[]> {
  const db = await getDb();
  return db
    .select()
    .from(schema.services)
    .where(and(eq(schema.services.businessId, businessId), eq(schema.services.active, true)))
    .orderBy(asc(schema.services.sort), asc(schema.services.name));
}

export interface BusinessPatch {
  name?: string;
  websiteUrl?: string | null;
  tradeId?: string;
  phone?: string | null;
  email?: string | null;
  addressLine?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  timezone?: string;
  logoAssetId?: string | null;
  brand?: BrandKit;
  profile?: BusinessProfile;
  settings?: BusinessSettings;
  onboarding?: OnboardingState;
  social?: SocialState;
}

export async function updateBusiness(businessId: string, patch: BusinessPatch, tx?: DbOrTx): Promise<Business> {
  const db = tx ?? (await getDb());
  const [business] = await db
    .update(schema.businesses)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(schema.businesses.id, businessId))
    .returning();
  if (!business) throw new Error("Business not found");
  return business;
}

/** Records an onboarding step as done (idempotent). */
export async function completeOnboardingStep(business: Business, step: OnboardingStep): Promise<void> {
  if (business.onboarding.completed.includes(step)) return;
  await updateBusiness(business.id, { onboarding: { ...business.onboarding, completed: [...business.onboarding.completed, step] } });
}

export function quotePath(business: Pick<Business, "slug">): string {
  return `/q/${business.slug}`;
}

export function quoteUrl(business: Pick<Business, "slug">): string {
  return appUrl() + quotePath(business);
}

/** Address shown on ads and typed by hand, without the scheme: "example.com/q/acme". */
export function quoteDisplayUrl(business: Pick<Business, "slug">): string {
  return quoteUrl(business).replace(/^https?:\/\//, "");
}

/** Text required beside ads in states that mandate a licence number, e.g. "Lic. #1045678". */
export function licenseLine(business: Pick<Business, "profile" | "region">): string | null {
  const number = business.profile.licenseNumber?.trim();
  if (!number) return null;
  const prefix = business.region?.trim().toUpperCase() === "CA" ? "CA Lic. #" : "Lic. #";
  return /^(lic|ccb|cslb|#)/i.test(number) ? number : prefix + number.replace(/^#/, "");
}

/** Badges safe to show for this business (California forbids advertising "bonded"). */
export function advertisedBadges(business: Pick<Business, "profile" | "region">): string[] {
  const california = business.region?.trim().toUpperCase() === "CA";
  return business.profile.badges.filter((b) => b.trim() && !(california && /bonded/i.test(b)));
}

const MISSING_ADDRESS = "Add your business mailing address in Settings, Business. US law requires it at the bottom of estimate and follow-up emails, so estimates wait for your review until it is there.";

/**
 * Why estimate and follow-up emails may not be sent for this business yet, or
 * null when they may. These emails carry an unsubscribe link and, under
 * CAN-SPAM, the sender's postal address.
 */
export function customerEmailBlocker(business: Pick<Business, "addressLine" | "city" | "region" | "postalCode">): string | null {
  const parts = [business.addressLine, business.city, business.region, business.postalCode];
  return parts.every((part) => part?.trim()) ? null : MISSING_ADDRESS;
}

/** What still blocks customer emails or publishing, in plain words for the dashboard. */
export function setupGaps(business: Business): string[] {
  const gaps: string[] = [];
  const blocker = customerEmailBlocker(business);
  if (blocker) gaps.push(blocker);
  if (!business.phone) gaps.push("Add a phone number so customers can call about their estimate.");
  return gaps;
}
