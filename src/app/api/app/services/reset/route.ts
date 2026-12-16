import { z } from "zod";
import { appRoute } from "@/server/http/route";
import { resetPriceBook } from "@/server/services/price-book";

export const dynamic = "force-dynamic";

// The literal keeps a stray empty POST from wiping a price book.
const body = z.strictObject({ confirm: z.literal(true, { error: "Confirm the reset first." }) });

/** Replaces the price book with the standard list for the business's trade. */
export const POST = appRoute({ body, limit: { name: "price-book-reset", limit: 10, windowMs: 60 * 60_000 } }, async ({ business }) => resetPriceBook(business));
