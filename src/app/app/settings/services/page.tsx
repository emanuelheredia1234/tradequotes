import type { Metadata } from "next";
import { PriceList } from "@/components/price-book/price-list";
import { SectionIntro } from "@/components/settings-ops/section-intro";
import { requireBusiness } from "@/server/auth/current";
import { listPriceBook, tradeCatalog } from "@/server/services/price-book";
import { getPack } from "@/server/trades";

export const metadata: Metadata = { title: "Services and prices" };
export const dynamic = "force-dynamic";

export default async function ServicesSettingsPage() {
  const { business } = await requireBusiness("/app/settings/services");
  const services = await listPriceBook(business.id);
  return (
    <div className="max-w-4xl">
      <SectionIntro title="Services and prices">
        The instant estimates customers get are calculated from these numbers. Keep them close to what you really charge.
      </SectionIntro>
      <PriceList services={services} catalog={tradeCatalog(business.tradeId)} tradeName={getPack(business.tradeId).name.toLowerCase()} />
    </div>
  );
}
