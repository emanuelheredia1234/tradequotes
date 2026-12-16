import { z } from "zod";
import { MAX_SERVICES } from "@/lib/dto/price-book";
import { appRoute } from "@/server/http/route";
import { reorderServices } from "@/server/services/price-book";

export const dynamic = "force-dynamic";

const body = z.strictObject({ ids: z.array(z.string().min(1).max(40)).max(MAX_SERVICES) });

/** Sets the order services appear in on the quote form. `ids` lists every service once. */
export const POST = appRoute({ body, limit: { name: "price-book-write", limit: 120, windowMs: 60_000 } }, async ({ business, body }) => ({
  services: await reorderServices(business.id, body.ids),
}));
