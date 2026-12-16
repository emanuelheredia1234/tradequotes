import type { Metadata } from "next";
import { BrandForm } from "@/components/settings/brand-form";
import { FONT_PAIR_IDS } from "@/lib/dto/settings";
import { requireBusiness } from "@/server/auth/current";
import { logoPath } from "@/server/businesses/public";
import { FONT_PAIRS } from "@/server/creative/fonts";
import { getPack } from "@/server/trades";
import { fontSamples, sectionData } from "@/server/settings/profile";

export const metadata: Metadata = { title: "Brand" };
export const dynamic = "force-dynamic";

export default async function BrandSettingsPage() {
  const { business } = await requireBusiness("/app/settings/brand");
  const url = await logoPath(business);
  const samples = fontSamples(business.name, business.brand.tagline || getPack(business.tradeId).name);
  const fonts = FONT_PAIR_IDS.map((id) => ({ id, label: FONT_PAIRS[id].label, sample: samples[id] }));
  return <BrandForm initial={sectionData(business).brand} logo={business.logoAssetId && url ? { id: business.logoAssetId, url } : null} fonts={fonts} />;
}
