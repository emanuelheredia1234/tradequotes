import { z } from "zod";
import { MAX_PRICE_CENTS, MAX_SERVICES } from "@/lib/dto/price-book";
import { appRoute } from "@/server/http/route";
import { addFromTrade, copyService, createService, listPriceBook, updatePrices } from "@/server/services/price-book";
import { parseServiceFields } from "@/server/services/schema";

export const dynamic = "force-dynamic";

const WRITE_LIMIT = { name: "price-book-write", limit: 120, windowMs: 60_000 };

/** The price book, switched-off services included, in the order customers see it. */
export const GET = appRoute({}, async ({ business }) => ({ services: await listPriceBook(business.id) }));

const createBody = z.discriminatedUnion(
  "source",
  [
    // Fields are checked by the price-book rules below so errors carry the editor's field paths.
    z.strictObject({ source: z.literal("blank"), service: z.unknown() }),
    z.strictObject({
      source: z.literal("trade"),
      tradeId: z.string().trim().min(1, { error: "Choose a trade." }).max(60),
      keys: z.array(z.string().max(80)).min(1, { error: "Pick at least one service." }).max(MAX_SERVICES),
    }),
    z.strictObject({ source: z.literal("copy"), id: z.string().min(1).max(40) }),
  ],
  { error: "Say where the new service comes from." },
);

/** Adds a service: the contractor's own, a set from a trade list, or a copy of an existing one. */
export const POST = appRoute({ body: createBody, limit: WRITE_LIMIT }, async ({ business, body }) => {
  switch (body.source) {
    case "blank":
      return { service: await createService(business.id, parseServiceFields(body.service, "service")) };
    case "trade": {
      const result = await addFromTrade(business.id, body.tradeId, body.keys);
      return { added: result.added, skipped: result.skipped };
    }
    case "copy":
      return { service: await copyService(business.id, body.id) };
  }
});

const price = z.int({ error: "Enter a price in dollars." }).min(0, { error: "Prices cannot be negative." }).max(MAX_PRICE_CENTS, { error: "That price is higher than this app accepts." });

const pricesBody = z.strictObject({
  updates: z
    .array(z.strictObject({ id: z.string().min(1).max(40), priceLowCents: price, priceHighCents: price, active: z.boolean().optional() }))
    .min(1, { error: "Change a price first." })
    .max(MAX_SERVICES),
});

/** Saves several prices and switches at once (the first-run price check). */
export const PATCH = appRoute({ body: pricesBody, limit: WRITE_LIMIT }, async ({ business, body }) => ({ services: await updatePrices(business.id, body.updates) }));
