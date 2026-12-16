import { appRoute } from "@/server/http/route";
import { getPriceBookService, removeService, updateService } from "@/server/services/price-book";
import { servicePatchSchema, type ServicePatch } from "@/server/services/schema";

export const dynamic = "force-dynamic";

type ServiceParams = { id: string };

const WRITE_LIMIT = { name: "price-book-write", limit: 120, windowMs: 60_000 };

export const GET = appRoute<undefined, undefined, ServiceParams>({}, async ({ business, params }) => ({ service: await getPriceBookService(business.id, params.id) }));

/** Changes any subset of a service's fields; the result must still be a valid service. */
export const PATCH = appRoute<ServicePatch, undefined, ServiceParams>({ body: servicePatchSchema, limit: WRITE_LIMIT }, async ({ business, params, body }) => ({
  service: await updateService(business.id, params.id, body),
}));

/** Deletes the service, or switches it off when quote requests refer to it (the response says which). */
export const DELETE = appRoute<undefined, undefined, ServiceParams>({ limit: WRITE_LIMIT }, async ({ business, params }) => removeService(business.id, params.id));
