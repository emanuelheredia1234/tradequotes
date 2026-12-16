import "server-only";
import type { TradePack, TradePackService } from "@/lib/types";
import { dollarsToCents } from "@/lib/format";
import type { PricedService } from "../estimate/engine";
import type { Service } from "../db/schema";
import { parseTradePack } from "./schema";
import { RAW_PACKS } from "./packs";

/**
 * Trade packs: starting price books, quote-form questions and ad copy for the
 * common home-service trades. A contractor's own price book is copied from a
 * pack at sign-up and then edited freely; packs are never read at quote time.
 */

let cache: Map<string, TradePack> | null = null;

function packs(): Map<string, TradePack> {
  if (!cache) {
    cache = new Map();
    for (const [name, raw] of Object.entries(RAW_PACKS)) {
      const pack = parseTradePack(raw, name);
      cache.set(pack.id, pack);
    }
    if (!cache.has("general")) throw new Error('The "general" trade pack is missing.');
  }
  return cache;
}

export const GENERAL_TRADE = "general";

/** Every pack, alphabetical by name, with the catch-all last. */
export function listPacks(): TradePack[] {
  return [...packs().values()].sort((a, b) => (a.id === GENERAL_TRADE ? 1 : b.id === GENERAL_TRADE ? -1 : a.name.localeCompare(b.name)));
}

/** The pack for a trade id; unknown ids get the general pack. */
export function getPack(id: string | null | undefined): TradePack {
  return packs().get(id ?? "") ?? packs().get(GENERAL_TRADE)!;
}

export function isKnownTrade(id: string): boolean {
  return packs().has(id);
}

/**
 * Ranks trades by how often their keywords appear in a piece of text (a
 * website, a business name). Longer phrases count more, so "tree service"
 * beats a stray "service".
 */
export function detectTrade(text: string): { id: string; name: string; score: number }[] {
  const haystack = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const results: { id: string; name: string; score: number }[] = [];
  for (const pack of packs().values()) {
    if (pack.id === GENERAL_TRADE) continue;
    let score = 0;
    for (const alias of pack.aliases) {
      const needle = ` ${alias.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
      if (needle.trim().length < 3) continue;
      let from = 0;
      let hits = 0;
      while (hits < 25) {
        const at = haystack.indexOf(needle, from);
        if (at === -1) break;
        hits++;
        from = at + needle.length - 1;
      }
      // Diminishing returns per alias so one repeated word cannot dominate.
      score += Math.log2(1 + hits) * needle.trim().split(" ").length;
    }
    if (score > 0) results.push({ id: pack.id, name: pack.name, score: Math.round(score * 100) / 100 });
  }
  return results.sort((a, b) => b.score - a.score);
}

/** Column values for copying a pack service into a contractor's price book. */
export function packServiceValues(service: TradePackService, sort: number) {
  return {
    key: service.key,
    name: service.name,
    description: service.description,
    unit: service.unit,
    unitLabel: service.unitLabel,
    priceLowCents: dollarsToCents(service.priceLow),
    priceHighCents: dollarsToCents(service.priceHigh),
    minChargeCents: dollarsToCents(service.minCharge),
    defaultQty: service.defaultQty,
    durationHint: service.durationHint,
    urgent: service.urgent,
    questions: service.questions,
    // Small urgent jobs are booked directly; everything else starts with a visit.
    bookingMode: service.urgent && (service.unit === "visit" || service.unit === "hour") ? ("job" as const) : ("visit" as const),
    sort,
  };
}

/** The shape the estimate engine prices, from a price-book row. */
export function pricedService(row: Service): PricedService {
  return {
    key: row.key,
    name: row.name,
    unit: row.unit,
    unitLabel: row.unitLabel,
    priceLowCents: row.priceLowCents,
    priceHighCents: row.priceHighCents,
    minChargeCents: row.minChargeCents,
    defaultQty: row.defaultQty,
    questions: row.questions,
  };
}

/** The same shape straight from a pack, for previews and tests. */
export function pricedPackService(service: TradePackService): PricedService {
  return {
    key: service.key,
    name: service.name,
    unit: service.unit,
    unitLabel: service.unitLabel,
    priceLowCents: dollarsToCents(service.priceLow),
    priceHighCents: dollarsToCents(service.priceHigh),
    minChargeCents: dollarsToCents(service.minCharge),
    defaultQty: service.defaultQty,
    questions: service.questions,
  };
}
