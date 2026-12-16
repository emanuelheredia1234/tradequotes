import "server-only";
import { roundRange } from "@/lib/format";
import { newId } from "@/lib/ids";
import type { EstimateLineItem, EstimateTier, LeadAnswer, PriceEffect, ServiceQuestion, ServiceUnit } from "@/lib/types";

/**
 * Price-book maths. Pure functions: no database, no AI.
 *
 * A service is priced as quantity x unit price range, adjusted by the effects
 * attached to the customer's answers, never below the minimum charge. The
 * language model may suggest a quantity or a complexity factor, but every
 * number shown to a customer is computed here.
 */

export interface PricedService {
  key: string;
  name: string;
  unit: ServiceUnit;
  unitLabel: string;
  priceLowCents: number;
  priceHighCents: number;
  minChargeCents: number;
  defaultQty: number;
  questions: ServiceQuestion[];
}

export type AnswerValue = string | number | boolean;
export type AnswerMap = Record<string, AnswerValue | undefined>;

/** Bounds on the judgement factor the AI may apply for access, condition or difficulty. */
export const COMPLEXITY_MIN = 0.85;
export const COMPLEXITY_MAX = 1.35;
/** Above this high/low ratio a range is too wide to be useful and is presented as a ballpark. */
export const MAX_USEFUL_SPREAD = 2;

const QTY_LIMIT = 1_000_000;

export interface ServicePrice {
  quantity: number;
  /** answer: the customer gave it. option: implied by a chosen size band. default: assumed. override: supplied by the caller. */
  quantitySource: "answer" | "option" | "default" | "override";
  lowCents: number;
  highCents: number;
  /** True when the minimum charge set the price. */
  atMinimum: boolean;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function effectsFor(question: ServiceQuestion, value: AnswerValue | undefined): PriceEffect | null {
  if (value === undefined) return null;
  if (question.type === "select") return question.options.find((o) => o.value === value) ?? null;
  if (question.type === "boolean") return value === true ? (question.whenTrue ?? null) : null;
  return null;
}

/** Prices one service for a set of validated answers. */
export function priceService(
  service: PricedService,
  answers: AnswerMap,
  opts: { quantity?: number | null; complexity?: number | null } = {},
): ServicePrice {
  let quantity = service.defaultQty > 0 ? service.defaultQty : 1;
  let quantitySource: ServicePrice["quantitySource"] = "default";
  const effects: PriceEffect[] = [];

  for (const question of service.questions) {
    const value = answers[question.key];
    if (question.type === "number" && question.role === "quantity" && typeof value === "number" && value > 0) {
      quantity = value;
      quantitySource = "answer";
      continue;
    }
    const effect = effectsFor(question, value);
    if (!effect) continue;
    if (typeof effect.qty === "number" && effect.qty > 0 && quantitySource !== "answer") {
      quantity = effect.qty;
      quantitySource = "option";
    }
    effects.push(effect);
  }
  if (typeof opts.quantity === "number" && Number.isFinite(opts.quantity) && opts.quantity > 0) {
    quantity = opts.quantity;
    quantitySource = "override";
  }
  quantity = clampNumber(quantity, 0.01, QTY_LIMIT);

  let low = quantity * service.priceLowCents;
  let high = quantity * service.priceHighCents;
  for (const effect of effects) {
    const multiply = typeof effect.multiply === "number" && effect.multiply > 0 ? effect.multiply : 1;
    low = low * multiply + (effect.addLow ?? 0) * 100;
    high = high * multiply + (effect.addHigh ?? 0) * 100;
  }
  const complexity = clampNumber(opts.complexity ?? 1, COMPLEXITY_MIN, COMPLEXITY_MAX);
  low *= complexity;
  high *= complexity;

  const atMinimum = low < service.minChargeCents;
  low = Math.max(low, service.minChargeCents, 0);
  high = Math.max(high, low);
  return { quantity, quantitySource, lowCents: Math.round(low), highCents: Math.round(high), atMinimum };
}

export interface ValidatedAnswers {
  answers: AnswerMap;
  /** Field key → message, for required questions left blank or values that make no sense. */
  errors: Record<string, string>;
}

/**
 * Coerces raw form input to typed answers. Unknown keys are dropped, numbers
 * are bounded, select values must be one of the options.
 */
export function validateAnswers(service: PricedService, raw: Record<string, unknown>): ValidatedAnswers {
  const answers: AnswerMap = {};
  const errors: Record<string, string> = {};
  for (const question of service.questions) {
    const value = raw[question.key];
    const blank = value === undefined || value === null || value === "";
    if (blank) {
      if (question.required) errors[question.key] = "Please answer this question.";
      continue;
    }
    if (question.type === "number") {
      const n = typeof value === "number" ? value : Number(String(value).replace(/[, ]/g, ""));
      if (!Number.isFinite(n) || n <= 0) {
        errors[question.key] = "Enter a number greater than zero.";
        continue;
      }
      const min = question.min ?? 0;
      const max = question.max ?? QTY_LIMIT;
      if (n < min || n > max) {
        errors[question.key] = `Enter a number between ${min.toLocaleString("en-US")} and ${max.toLocaleString("en-US")}.`;
        continue;
      }
      answers[question.key] = n;
    } else if (question.type === "select") {
      const option = question.options.find((o) => o.value === value);
      if (!option) {
        errors[question.key] = "Choose one of the options.";
        continue;
      }
      answers[question.key] = option.value;
    } else if (question.type === "boolean") {
      answers[question.key] = value === true || value === "true" || value === "yes";
    } else {
      answers[question.key] = String(value).trim().slice(0, 500);
    }
  }
  return { answers, errors };
}

/** Human-readable answers for the estimate page, emails and the contractor's lead view. */
export function describeAnswers(service: PricedService, answers: AnswerMap): LeadAnswer[] {
  const out: LeadAnswer[] = [];
  for (const question of service.questions) {
    const value = answers[question.key];
    if (value === undefined) continue;
    let display: string;
    if (question.type === "select") display = question.options.find((o) => o.value === value)?.label ?? String(value);
    else if (question.type === "boolean") display = value ? "Yes" : "No";
    else if (question.type === "number") display = `${Number(value).toLocaleString("en-US")}${question.unit ? " " + question.unit : ""}`;
    else display = String(value);
    out.push({ key: question.key, label: question.label, display, value });
  }
  return out;
}

/**
 * The question whose options are grades of the same job (material, finish,
 * system size): a select with at least three options that change the price
 * but not the quantity. Used for good / better / best.
 */
export function tierQuestion(service: PricedService): Extract<ServiceQuestion, { type: "select" }> | null {
  for (const question of service.questions) {
    if (question.type !== "select" || question.options.length < 3) continue;
    if (question.options.some((o) => o.qty !== undefined)) continue;
    const factors = new Set(question.options.map((o) => `${o.multiply ?? 1}|${o.addLow ?? 0}|${o.addHigh ?? 0}`));
    if (factors.size >= 3) return question;
  }
  return null;
}

/** Up to three alternatives (cheapest, the customer's choice or the middle one, priciest), cheapest first. */
export function buildTiers(
  service: PricedService,
  answers: AnswerMap,
  opts: { quantity?: number | null; complexity?: number | null } = {},
): EstimateTier[] {
  const question = tierQuestion(service);
  if (!question) return [];
  const selected = answers[question.key];
  const priced = question.options
    .map((option) => {
      const price = priceService(service, { ...answers, [question.key]: option.value }, opts);
      const rounded = roundRange(price.lowCents, price.highCents);
      return { key: option.value, label: option.label, totalLowCents: rounded.lowCents, totalHighCents: rounded.highCents, selected: option.value === selected };
    })
    .sort((a, b) => a.totalLowCents + a.totalHighCents - (b.totalLowCents + b.totalHighCents));
  if (priced.length <= 3) return priced;
  const first = priced[0];
  const last = priced[priced.length - 1];
  const chosen = priced.find((t) => t.selected && t !== first && t !== last);
  const middle = chosen ?? priced[Math.floor((priced.length - 1) / 2)];
  return [first, middle, last];
}

export interface DraftLine {
  service: PricedService;
  answers: AnswerMap;
  quantity?: number | null;
  complexity?: number | null;
  /** Shown to the contractor, e.g. why the item was added. */
  note?: string;
}

export interface CustomLine {
  name: string;
  description: string;
  lowCents: number;
  highCents: number;
}

export interface EstimateTotals {
  lineItems: EstimateLineItem[];
  /** Rounded figures shown to the customer. */
  totalLowCents: number;
  totalHighCents: number;
  /** high / low after rounding. */
  spread: number;
  /** True when at least one quantity was assumed rather than given. */
  assumedQuantity: boolean;
}

const lineId = () => newId("itm");

/** Prices every line, sums them and rounds the total once. */
export function totalEstimate(lines: DraftLine[], custom: CustomLine[] = []): EstimateTotals {
  const lineItems: EstimateLineItem[] = [];
  let low = 0;
  let high = 0;
  let assumedQuantity = false;
  for (const line of lines) {
    const price = priceService(line.service, line.answers, { quantity: line.quantity, complexity: line.complexity });
    const needsQuantity = line.service.unit !== "job" && line.service.unit !== "visit";
    if (needsQuantity && price.quantitySource === "default") assumedQuantity = true;
    low += price.lowCents;
    high += price.highCents;
    lineItems.push({
      id: lineId(),
      name: line.service.name,
      description: line.note ?? "",
      quantity: Math.round(price.quantity * 100) / 100,
      unitLabel: line.service.unitLabel,
      unitLowCents: Math.round(price.lowCents / price.quantity),
      unitHighCents: Math.round(price.highCents / price.quantity),
      totalLowCents: price.lowCents,
      totalHighCents: price.highCents,
      basis: "price_book",
      serviceKey: line.service.key,
    });
  }
  for (const item of custom) {
    const itemLow = Math.max(0, Math.round(item.lowCents));
    const itemHigh = Math.max(itemLow, Math.round(item.highCents));
    low += itemLow;
    high += itemHigh;
    lineItems.push({
      id: lineId(),
      name: item.name,
      description: item.description,
      quantity: 1,
      unitLabel: "estimated",
      unitLowCents: itemLow,
      unitHighCents: itemHigh,
      totalLowCents: itemLow,
      totalHighCents: itemHigh,
      basis: "custom",
      serviceKey: null,
    });
  }
  const rounded = roundRange(low, high);
  return {
    lineItems,
    totalLowCents: rounded.lowCents,
    totalHighCents: rounded.highCents,
    spread: rounded.lowCents > 0 ? rounded.highCents / rounded.lowCents : Infinity,
    assumedQuantity,
  };
}

/** Recomputes totals after a contractor edits line items by hand. */
export function sumLineItems(items: Pick<EstimateLineItem, "totalLowCents" | "totalHighCents">[]): { totalLowCents: number; totalHighCents: number } {
  const low = items.reduce((s, i) => s + Math.max(0, i.totalLowCents), 0);
  const high = items.reduce((s, i) => s + Math.max(0, i.totalHighCents), 0);
  const rounded = roundRange(low, Math.max(low, high));
  return { totalLowCents: rounded.lowCents, totalHighCents: rounded.highCents };
}

/** Case-insensitive check of a free-text request against a trade's emergency phrases. */
export function matchEmergency(text: string, keywords: string[]): string | null {
  const haystack = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  for (const keyword of keywords) {
    const needle = keyword.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (needle && haystack.includes(` ${needle} `)) return keyword;
  }
  return null;
}
