import "server-only";
import type { AnswerInput, PricePreview, ServiceFields } from "@/lib/dto/price-book";
import { buildTiers, priceService, totalEstimate, validateAnswers, type PricedService } from "../estimate/engine";

/**
 * "Try it": the range a customer would be shown for sample answers, computed
 * by the same engine that prices real quote requests, so what the contractor
 * sees here is exactly what a customer gets from these numbers.
 */
export function previewPrice(fields: ServiceFields, rawAnswers: Record<string, AnswerInput>, opts: { showTiers: boolean }): PricePreview {
  const service: PricedService = {
    key: "preview",
    name: fields.name,
    unit: fields.unit,
    unitLabel: fields.unitLabel,
    priceLowCents: fields.priceLowCents,
    priceHighCents: fields.priceHighCents,
    minChargeCents: fields.minChargeCents,
    defaultQty: fields.defaultQty,
    questions: fields.questions,
  };
  const { answers, errors } = validateAnswers(service, rawAnswers);
  const price = priceService(service, answers);
  // The total is rounded exactly as an estimate's total is.
  const total = totalEstimate([{ service, answers }]);
  return {
    lowCents: total.totalLowCents,
    highCents: total.totalHighCents,
    exactLowCents: price.lowCents,
    exactHighCents: price.highCents,
    quantity: price.quantity,
    quantitySource: price.quantitySource,
    atMinimum: price.atMinimum,
    tiers: opts.showTiers ? buildTiers(service, answers) : [],
    answerErrors: errors,
  };
}
