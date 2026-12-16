/**
 * Shapes the price book screens exchange with the server, plus the small
 * helpers both sides need (key generation, dollar input). Plain JSON only.
 *
 * Service prices travel in integer cents, like the database. Answer effects
 * (`PriceEffect`) are whole dollars, like the trade packs they are copied from.
 */
import type { BookingKind, EstimateTier, ServiceQuestion, ServiceUnit } from "../types";

export const MAX_SERVICES = 60;
export const MAX_QUESTIONS = 8;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 8;
/** Largest price a contractor can type: $1,000,000 per unit. */
export const MAX_PRICE_CENTS = 100_000_000;
export const MAX_QUANTITY = 1_000_000;
/** Bounds for "changes the price by": from -90% to +900%. */
export const MIN_MULTIPLY = 0.1;
export const MAX_MULTIPLY = 10;

/** Editable fields of a service. */
export interface ServiceFields {
  name: string;
  description: string;
  unit: ServiceUnit;
  unitLabel: string;
  priceLowCents: number;
  priceHighCents: number;
  minChargeCents: number;
  defaultQty: number;
  durationHint: string;
  urgent: boolean;
  bookingMode: BookingKind;
  questions: ServiceQuestion[];
}

export interface PriceBookService extends ServiceFields {
  id: string;
  /** Stable identifier used by quote requests; set once from the first name. */
  key: string;
  active: boolean;
  sort: number;
  /** Quote requests that refer to this service. */
  requestCount: number;
  /**
   * When the service was last saved (ISO). The editor sends it back with a
   * save, so a save based on an older copy is refused instead of silently
   * undoing changes made in another window.
   */
  version: string;
}

/** One row of the quick price editor: the nine-in-ten edit. */
export interface PriceUpdate {
  id: string;
  priceLowCents: number;
  priceHighCents: number;
  active?: boolean;
}

export interface TradeCatalogService {
  key: string;
  name: string;
  description: string;
  unitLabel: string;
  priceLowCents: number;
  priceHighCents: number;
}

export interface TradeCatalogEntry {
  id: string;
  name: string;
  services: TradeCatalogService[];
}

export type AnswerInput = string | number | boolean;

export interface PricePreviewRequest {
  service: ServiceFields;
  answers: Record<string, AnswerInput>;
}

export interface PricePreview {
  /** The range the customer is shown, rounded the way estimates are. */
  lowCents: number;
  highCents: number;
  /** The price before rounding. */
  exactLowCents: number;
  exactHighCents: number;
  quantity: number;
  quantitySource: "answer" | "option" | "default" | "override";
  /** The minimum charge set the low end. */
  atMinimum: boolean;
  /** Good / better / best options, when the business shows them and the service has a grade question. */
  tiers: EstimateTier[];
  /** Answers the quote form would refuse, by question key. */
  answerErrors: Record<string, string>;
}

export const SERVICE_UNITS: readonly { value: ServiceUnit; label: string; unitLabel: string; quantityNoun: string }[] = [
  { value: "job", label: "Per job", unitLabel: "per job", quantityNoun: "jobs" },
  { value: "sqft", label: "Per square foot", unitLabel: "per sq ft", quantityNoun: "sq ft" },
  { value: "linear_ft", label: "Per linear foot", unitLabel: "per linear ft", quantityNoun: "linear ft" },
  { value: "square", label: "Per roofing square", unitLabel: "per square", quantityNoun: "squares" },
  { value: "room", label: "Per room", unitLabel: "per room", quantityNoun: "rooms" },
  { value: "each", label: "Per item", unitLabel: "each", quantityNoun: "items" },
  { value: "hour", label: "Per hour", unitLabel: "per hour", quantityNoun: "hours" },
  { value: "cubic_yard", label: "Per cubic yard", unitLabel: "per cubic yard", quantityNoun: "cubic yards" },
  { value: "visit", label: "Per visit", unitLabel: "per visit", quantityNoun: "visits" },
];

export function unitInfo(unit: ServiceUnit) {
  return SERVICE_UNITS.find((u) => u.value === unit) ?? SERVICE_UNITS[0];
}

/** Job and visit prices are for the whole thing; every other unit is multiplied by a size. */
export function isSizedUnit(unit: ServiceUnit): boolean {
  return unit !== "job" && unit !== "visit";
}

export const QUESTION_KINDS: readonly { type: ServiceQuestion["type"]; label: string; hint: string }[] = [
  { type: "select", label: "Choice", hint: "Pick one of a few answers" },
  { type: "number", label: "Number", hint: "A size or a count" },
  { type: "boolean", label: "Yes or no", hint: "A simple yes or no" },
  { type: "text", label: "Text", hint: "Their own words" },
];

// ───────────────────────────── Keys ─────────────────────────────

/** Question keys: lowercase words joined by underscores, starting with a letter (the trade-pack format). */
export const QUESTION_KEY = /^[a-z][a-z0-9_]*$/;
/** Option values and service keys: lowercase words joined by hyphens. */
export const SLUG_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const KEY_MAX = 40;

function words(label: string): string[] {
  return label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function unique(base: string, taken: ReadonlySet<string>, joiner: string): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `${joiner}${n}`;
    const candidate = base.slice(0, KEY_MAX - suffix.length) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}

function trimTo(text: string, joiner: string): string {
  const cut = text.slice(0, KEY_MAX);
  return cut.endsWith(joiner) ? cut.replace(new RegExp(`\\${joiner}+$`), "") : cut;
}

/** "How big is the room?" → "how_big_is_the_room", unique among `taken`. */
export function questionKeyFrom(label: string, taken: ReadonlySet<string>): string {
  const joined = trimTo(words(label).join("_"), "_");
  const base = !joined ? "question" : /^[a-z]/.test(joined) ? joined : trimTo(`q_${joined}`, "_");
  return unique(base, taken, "_");
}

/** "Large (over 200 sq ft)" → "large-over-200-sq-ft", unique among `taken`. */
export function slugKeyFrom(label: string, taken: ReadonlySet<string>, fallback: string): string {
  const joined = trimTo(words(label).join("-"), "-");
  return unique(joined || fallback, taken, "-");
}

// ───────────────────────────── Dollar input ─────────────────────────────

/** Cents as a contractor types dollars: "4800", or "12.50" when there are cents. */
export function dollarsInput(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

/** Typed dollars ("$4,800", "12.5") to cents; null when it is not an amount. */
export function parseDollars(text: string): number | null {
  const cleaned = text.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

/** "+35%", "−50%": a multiplier as the change a contractor thinks in. */
export function percentChange(multiply: number): string {
  const pct = Math.round((multiply - 1) * 1000) / 10;
  if (pct === 0) return "no change";
  return `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`;
}
