import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ServiceEditor } from "@/components/price-book/service-editor";
import { requireBusiness } from "@/server/auth/current";
import { HttpError } from "@/server/http/errors";
import { getPriceBookService } from "@/server/services/price-book";
import type { PriceBookService } from "@/lib/dto/price-book";

export const metadata: Metadata = { title: "Edit service" };
export const dynamic = "force-dynamic";

export default async function EditServicePage({ params }: PageProps<"/app/settings/services/[id]">) {
  const { id } = await params;
  const { business } = await requireBusiness(`/app/settings/services/${id}`);
  let service: PriceBookService;
  try {
    service = await getPriceBookService(business.id, id);
  } catch (err) {
    // Another business's service answers exactly like one that does not exist.
    if (err instanceof HttpError && err.status === 404) notFound();
    throw err;
  }
  // Keyed by id so moving to a copy starts a fresh editor.
  return <ServiceEditor key={service.id} service={service} />;
}
