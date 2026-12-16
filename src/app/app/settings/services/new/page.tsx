import type { Metadata } from "next";
import { ServiceEditor } from "@/components/price-book/service-editor";
import { requireBusiness } from "@/server/auth/current";

export const metadata: Metadata = { title: "New service" };
export const dynamic = "force-dynamic";

export default async function NewServicePage() {
  await requireBusiness("/app/settings/services/new");
  return <ServiceEditor service={null} />;
}
