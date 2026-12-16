import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AdWorkspace } from "@/components/ads/ad-workspace";
import { requireBusiness } from "@/server/auth/current";
import { adDetail } from "@/server/campaigns/dashboard";
import { HttpError } from "@/server/http/errors";

export const metadata: Metadata = { title: "Ad" };
export const dynamic = "force-dynamic";

export default async function AdPage(props: PageProps<"/app/ads/[creativeId]">) {
  const { creativeId } = await props.params;
  const { business } = await requireBusiness(`/app/ads/${encodeURIComponent(creativeId)}`);
  const ad = await adDetail(business, creativeId).catch((err: unknown) => {
    if (err instanceof HttpError && err.status === 404) return null;
    throw err;
  });
  if (!ad) notFound();
  return <AdWorkspace initial={ad} />;
}
