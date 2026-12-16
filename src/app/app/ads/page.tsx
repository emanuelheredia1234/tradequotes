import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import { LinkButton } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/card";
import { AdsTabs } from "@/components/ads/ads-tabs";
import { AdsGallery, ArchivedGallery } from "@/components/ads/gallery";
import { requireBusiness } from "@/server/auth/current";
import { adsOverview, archivedAds } from "@/server/campaigns/dashboard";

export const metadata: Metadata = { title: "Ads" };
export const dynamic = "force-dynamic";

export default async function AdsPage(props: PageProps<"/app/ads">) {
  const { business } = await requireBusiness("/app/ads");
  const { archived } = await props.searchParams;

  if (archived === "1") {
    const { ads } = await archivedAds(business);
    return (
      <div className="mx-auto max-w-6xl">
        <PageHeader
          title="Archived ads"
          description="Put away, not deleted. Open one to restore it."
          action={
            <LinkButton href="/app/ads" variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden="true" />}>
              Your ads
            </LinkButton>
          }
        />
        <ArchivedGallery ads={ads} />
      </div>
    );
  }

  const overview = await adsOverview(business);
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Ads" description="Made from your photos of finished work. Change the words, then post them to your accounts." />
      <AdsTabs />
      <AdsGallery initial={overview} />
    </div>
  );
}
