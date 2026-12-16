/**
 * Editing model of a service: what the contractor is typing, kept as text so
 * half-typed numbers survive, and its conversion to the API's fields. Keys of
 * new questions and choices are derived from their labels with the same
 * function the server uses, so the preview and the save agree on them; saved
 * keys are carried along untouched.
 */
import { dollarsInput, isSizedUnit, parseDollars, questionKeyFrom, slugKeyFrom, unitInfo, type ServiceFields } from "@/lib/dto/price-book";
import type { BookingKind, PriceEffect, ServiceQuestion, ServiceUnit } from "@/lib/types";

export type EffectPart = "qty" | "percent" | "add";

/** Each part is null when the answer does not do that; otherwise the typed text. */
export interface EffectDraft {
  qty: string | null;
  percent: string | null;
  addLow: string | null;
  addHigh: string | null;
}

export interface OptionDraft {
  uid: string;
  /** Saved value; null for a choice added in this editing session. */
  value: string | null;
  label: string;
  effect: EffectDraft;
}

export type QuestionType = ServiceQuestion["type"];

export interface QuestionDraft {
  uid: string;
  key: string | null;
  type: QuestionType;
  label: string;
  help: string;
  required: boolean;
  /** Number questions. */
  unit: string;
  min: string;
  max: string;
  quantity: boolean;
  /** Choice questions. */
  options: OptionDraft[];
  /** Yes or no questions: what "yes" does. */
  whenTrue: EffectDraft;
}

export interface ServiceDraft {
  name: string;
  description: string;
  unit: ServiceUnit;
  unitLabel: string;
  low: string;
  high: string;
  minCharge: string;
  defaultQty: string;
  durationHint: string;
  urgent: boolean;
  bookingMode: BookingKind;
  questions: QuestionDraft[];
}

let uidCounter = 0;
export const uid = (prefix: string) => `${prefix}${++uidCounter}`;

const NO_EFFECT: EffectDraft = { qty: null, percent: null, addLow: null, addHigh: null };

const numberText = (n: number | undefined) => (n === undefined ? "" : String(n));

function percentText(multiply: number): string {
  return String(Math.round((multiply - 1) * 10_000) / 100);
}

function effectDraft(effect: PriceEffect | undefined): EffectDraft {
  if (!effect) return { ...NO_EFFECT };
  return {
    qty: effect.qty === undefined ? null : String(effect.qty),
    percent: effect.multiply === undefined ? null : percentText(effect.multiply),
    addLow: effect.addLow === undefined && effect.addHigh === undefined ? null : numberText(effect.addLow),
    addHigh: effect.addLow === undefined && effect.addHigh === undefined ? null : numberText(effect.addHigh),
  };
}

export function emptyEffect(): EffectDraft {
  return { ...NO_EFFECT };
}

export function newOption(label = ""): OptionDraft {
  return { uid: uid("o"), value: null, label, effect: emptyEffect() };
}

export function newQuestion(type: QuestionType): QuestionDraft {
  return {
    uid: uid("q"),
    key: null,
    type,
    label: "",
    help: "",
    required: type === "select",
    unit: "",
    min: "",
    max: "",
    quantity: false,
    options: type === "select" ? [newOption(), newOption()] : [],
    whenTrue: emptyEffect(),
  };
}

function questionDraft(q: ServiceQuestion): QuestionDraft {
  const base = { ...newQuestion(q.type), key: q.key, label: q.label, help: q.help ?? "", required: Boolean(q.required) };
  switch (q.type) {
    case "number":
      return { ...base, unit: q.unit ?? "", min: numberText(q.min), max: numberText(q.max), quantity: q.role === "quantity" };
    case "select":
      return { ...base, options: q.options.map((o) => ({ uid: uid("o"), value: o.value, label: o.label, effect: effectDraft(o) })) };
    case "boolean":
      return { ...base, whenTrue: effectDraft(q.whenTrue) };
    case "text":
      return base;
  }
}

export function toDraft(fields: ServiceFields): ServiceDraft {
  return {
    name: fields.name,
    description: fields.description,
    unit: fields.unit,
    unitLabel: fields.unitLabel,
    low: dollarsInput(fields.priceLowCents),
    high: dollarsInput(fields.priceHighCents),
    minCharge: dollarsInput(fields.minChargeCents),
    defaultQty: String(fields.defaultQty),
    durationHint: fields.durationHint,
    urgent: fields.urgent,
    bookingMode: fields.bookingMode,
    questions: fields.questions.map(questionDraft),
  };
}

export function blankDraft(): ServiceDraft {
  return {
    name: "",
    description: "",
    unit: "job",
    unitLabel: unitInfo("job").unitLabel,
    low: "",
    high: "",
    minCharge: "0",
    defaultQty: "1",
    durationHint: "",
    urgent: false,
    bookingMode: "visit",
    questions: [],
  };
}

// ───────────────────────────── To API fields ─────────────────────────────

/** Text that is not a number becomes NaN, which JSON sends as null and the server reports on that field. */
const num = (text: string) => (text.trim() === "" ? Number.NaN : Number(text.replace(/,/g, "")));
const cents = (text: string) => parseDollars(text) ?? Number.NaN;

function effectFields(effect: EffectDraft): PriceEffect {
  const out: PriceEffect = {};
  if (effect.qty !== null) out.qty = num(effect.qty);
  if (effect.percent !== null) {
    const pct = num(effect.percent);
    out.multiply = Number.isFinite(pct) ? Math.round((1 + pct / 100) * 10_000) / 10_000 : Number.NaN;
  }
  if (effect.addLow !== null || effect.addHigh !== null) {
    out.addLow = num(effect.addLow ?? "");
    out.addHigh = num(effect.addHigh ?? "");
  }
  return out;
}

function questionFields(q: QuestionDraft, key: string): ServiceQuestion {
  const base = { key, label: q.label.trim(), ...(q.required ? { required: true } : {}), ...(q.help.trim() ? { help: q.help.trim() } : {}) };
  switch (q.type) {
    case "number":
      return {
        ...base,
        type: "number",
        ...(q.unit.trim() ? { unit: q.unit.trim() } : {}),
        ...(q.min.trim() ? { min: num(q.min) } : {}),
        ...(q.max.trim() ? { max: num(q.max) } : {}),
        ...(q.quantity ? { role: "quantity" as const } : {}),
      };
    case "select": {
      const taken = new Set(q.options.flatMap((o) => (o.value ? [o.value] : [])));
      const options = q.options.map((o, i) => {
        const value = o.value ?? slugKeyFrom(o.label, taken, `choice-${i + 1}`);
        taken.add(value);
        return { value, label: o.label.trim(), ...effectFields(o.effect) };
      });
      return { ...base, type: "select", options };
    }
    case "boolean": {
      const effect = effectFields(q.whenTrue);
      return { ...base, type: "boolean", ...(Object.keys(effect).length ? { whenTrue: effect } : {}) };
    }
    case "text":
      return { ...base, type: "text" };
  }
}

/** The effective key of every question, in order (saved keys kept, new ones derived from labels). */
export function questionKeys(questions: QuestionDraft[]): string[] {
  const taken = new Set(questions.flatMap((q) => (q.key ? [q.key] : [])));
  return questions.map((q) => {
    if (q.key) return q.key;
    const key = questionKeyFrom(q.label, taken);
    taken.add(key);
    return key;
  });
}

export function toFields(draft: ServiceDraft): ServiceFields {
  const keys = questionKeys(draft.questions);
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    unit: draft.unit,
    unitLabel: draft.unitLabel.trim(),
    priceLowCents: cents(draft.low),
    priceHighCents: cents(draft.high),
    minChargeCents: draft.minCharge.trim() === "" ? 0 : cents(draft.minCharge),
    // A job or visit is priced once; only sized units use the typical quantity.
    defaultQty: isSizedUnit(draft.unit) ? num(draft.defaultQty) : 1,
    durationHint: draft.durationHint.trim(),
    urgent: draft.urgent,
    bookingMode: draft.bookingMode,
    questions: draft.questions.map((q, i) => questionFields(q, keys[i])),
  };
}

// ───────────────────────────── Effects in words ─────────────────────────────

export type EffectKind = string;

export function effectKind(effect: EffectDraft): EffectKind {
  const parts: EffectPart[] = [];
  if (effect.qty !== null) parts.push("qty");
  if (effect.percent !== null) parts.push("percent");
  if (effect.addLow !== null || effect.addHigh !== null) parts.push("add");
  return parts.join("+") || "none";
}

export function withKind(effect: EffectDraft, kind: EffectKind): EffectDraft {
  const parts = new Set(kind.split("+"));
  return {
    qty: parts.has("qty") ? (effect.qty ?? "") : null,
    percent: parts.has("percent") ? (effect.percent ?? "") : null,
    addLow: parts.has("add") ? (effect.addLow ?? "") : null,
    addHigh: parts.has("add") ? (effect.addHigh ?? "") : null,
  };
}

const KIND_LABELS: Record<string, string> = {
  none: "No change to the price",
  qty: "Sets the size of the job",
  percent: "Changes the price by a percentage",
  add: "Adds an amount",
  "qty+percent": "Sets the size and changes the price",
  "qty+add": "Sets the size and adds an amount",
  "percent+add": "Changes the price and adds an amount",
  "qty+percent+add": "Sets the size, changes the price and adds an amount",
};

/** The effects offered for an answer, plus the current one if a standard list combined them unusually. */
export function kindChoices(current: EffectKind, allowQty: boolean): { value: EffectKind; label: string }[] {
  const base = allowQty ? ["none", "qty", "percent", "add", "qty+percent"] : ["none", "percent", "add"];
  const list = base.includes(current) ? base : [...base, current];
  return list.map((value) => ({ value, label: KIND_LABELS[value] ?? value }));
}

/** True when a question decides the job size, so no other question may. */
export function setsSize(q: QuestionDraft): boolean {
  if (q.type === "number") return q.quantity;
  if (q.type === "select") return q.options.some((o) => o.effect.qty !== null);
  return false;
}
