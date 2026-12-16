import "server-only";
import { z } from "zod";
import {
  MAX_MULTIPLY,
  MAX_OPTIONS,
  MAX_PRICE_CENTS,
  MAX_QUANTITY,
  MAX_QUESTIONS,
  MIN_MULTIPLY,
  MIN_OPTIONS,
  QUESTION_KEY,
  SLUG_KEY,
  isSizedUnit,
  questionKeyFrom,
  slugKeyFrom,
  type ServiceFields,
} from "@/lib/dto/price-book";
import type { PriceEffect, QuestionOption, ServiceQuestion } from "@/lib/types";
import { badRequest } from "../http/errors";

/**
 * What a contractor may save as a price-book service. Stricter than the
 * trade-pack check in `trades/schema.ts` where a typo would misprice a real
 * customer (non-negative money, complete added amounts, one quantity question),
 * looser where packs are opinionated (questions are optional, a description
 * may be empty).
 *
 * Keys are optional on input: a new question or choice gets one generated
 * from its label, and an existing one keeps the key it was saved with because
 * the editor sends it back unchanged. Quote requests store answers by key.
 */

const cents = (what: string) =>
  z
    .int({ error: `Enter the ${what} in dollars.` })
    .min(0, { error: `The ${what} cannot be negative.` })
    .max(MAX_PRICE_CENTS, { error: `The ${what} is higher than this app accepts.` });

const wholeDollars = z
  .int({ error: "Use whole dollars." })
  .min(0, { error: "Use $0 or more." })
  .max(MAX_PRICE_CENTS / 100, { error: "That amount is higher than this app accepts." });

const effectShape = {
  qty: z.number({ error: "Enter a quantity." }).positive({ error: "Enter a quantity above zero." }).max(MAX_QUANTITY, { error: "That quantity is too large." }).optional(),
  multiply: z
    .number({ error: "Enter a percentage." })
    .min(MIN_MULTIPLY, { error: "A price can go down by 90% at most." })
    .max(MAX_MULTIPLY, { error: "A price can go up by 900% at most." })
    .optional(),
  addLow: wholeDollars.optional(),
  addHigh: wholeDollars.optional(),
};

type EffectInput = { qty?: number; multiply?: number; addLow?: number; addHigh?: number };

/**
 * An added amount needs both ends. Effects may be combined: the standard trade
 * lists pair a size with a per-unit adjustment ("one small room, about 120 sq
 * ft, costs a bit more per foot"), and the engine applies them in a fixed order.
 */
function checkEffect(effect: EffectInput, ctx: z.RefinementCtx, allowQty: boolean): void {
  const adds = effect.addLow !== undefined || effect.addHigh !== undefined;
  if (!allowQty && effect.qty !== undefined) ctx.addIssue({ code: "custom", message: "A yes or no answer cannot set the quantity.", path: ["qty"] });
  if (adds) {
    if (effect.addLow === undefined) ctx.addIssue({ code: "custom", message: "Enter the low amount.", path: ["addLow"] });
    if (effect.addHigh === undefined) ctx.addIssue({ code: "custom", message: "Enter the high amount.", path: ["addHigh"] });
    if (effect.addLow !== undefined && effect.addHigh !== undefined && effect.addHigh < effect.addLow) {
      ctx.addIssue({ code: "custom", message: "The high amount must be at least the low amount.", path: ["addHigh"] });
    }
  }
}

/**
 * One line of plain text. Names and labels end up in email subjects, on the
 * public quote form and in estimate emails; a line break or other control
 * character there is never intended and can break a header or a layout.
 */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const oneLine = (schema: z.ZodString) => schema.refine((value) => !CONTROL.test(value), { error: "Use a single line of plain text." });

const label = oneLine(z.string({ error: "Enter the question." }).trim().min(1, { error: "Enter the question." }).max(80, { error: "Keep the question under 80 characters." }));
const help = oneLine(z.string().trim().max(160, { error: "Keep the hint under 160 characters." })).optional();
const questionKey = z.string().regex(QUESTION_KEY, { error: "Question keys use lowercase letters, digits and underscores." }).max(40).optional();

const optionSchema = z
  .strictObject({
    value: z.string().regex(SLUG_KEY, { error: "Choice keys use lowercase letters, digits and hyphens." }).max(40).optional(),
    label: oneLine(z.string({ error: "Name this choice." }).trim().min(1, { error: "Name this choice." }).max(60, { error: "Keep the choice under 60 characters." })),
    ...effectShape,
  })
  .superRefine((option, ctx) => checkEffect(option, ctx, true));

const questionInput = z.discriminatedUnion("type", [
  z
    .strictObject({
      type: z.literal("number"),
      key: questionKey,
      label,
      help,
      required: z.boolean().optional(),
      unit: oneLine(z.string().trim().max(20, { error: "Keep the unit under 20 characters." })).optional(),
      min: z.number({ error: "Enter a number." }).min(0, { error: "The smallest answer cannot be negative." }).max(MAX_QUANTITY).optional(),
      max: z.number({ error: "Enter a number." }).positive({ error: "The largest answer must be above zero." }).max(MAX_QUANTITY, { error: "That number is too large." }).optional(),
      role: z.literal("quantity").optional(),
    })
    .superRefine((q, ctx) => {
      if (q.min !== undefined && q.max !== undefined && q.max <= q.min) ctx.addIssue({ code: "custom", message: "The largest answer must be above the smallest.", path: ["max"] });
    }),
  z.strictObject({
    type: z.literal("select"),
    key: questionKey,
    label,
    help,
    required: z.boolean().optional(),
    options: z
      .array(optionSchema, { error: "Add the choices." })
      .min(MIN_OPTIONS, { error: `A choice question needs at least ${MIN_OPTIONS} choices.` })
      .max(MAX_OPTIONS, { error: `Use ${MAX_OPTIONS} choices or fewer.` }),
  }),
  z.strictObject({
    type: z.literal("boolean"),
    key: questionKey,
    label,
    help,
    required: z.boolean().optional(),
    whenTrue: z
      .strictObject(effectShape)
      .superRefine((effect, ctx) => checkEffect(effect, ctx, false))
      .optional(),
  }),
  z.strictObject({ type: z.literal("text"), key: questionKey, label, help, required: z.boolean().optional() }),
], { error: "Choose what kind of question this is." });

type QuestionInput = z.infer<typeof questionInput>;

const text = (max: number, what: string) => z.string().trim().max(max, { error: `Keep the ${what} under ${max} characters.` });
/** The description is shown as a paragraph, so line breaks are fine; other control characters are not. */
const paragraph = (max: number, what: string) => text(max, what).refine((value) => !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(value), { error: "Use plain text." });

/** Field rules shared by create (all required) and update (any subset). */
export const serviceShape = {
  name: oneLine(z.string({ error: "Enter a name." }).trim().min(1, { error: "Enter a name." }).max(60, { error: "Keep the name under 60 characters." })),
  description: paragraph(280, "description"),
  unit: z.enum(["job", "sqft", "linear_ft", "hour", "each", "room", "square", "cubic_yard", "visit"], { error: "Choose how this service is priced." }),
  unitLabel: oneLine(z.string({ error: "Enter how the price is shown." }).trim().min(1, { error: "Enter how the price is shown, for example per sq ft." }).max(24, { error: "Keep this under 24 characters." })),
  priceLowCents: cents("low price"),
  priceHighCents: cents("high price"),
  minChargeCents: cents("minimum charge"),
  defaultQty: z.number({ error: "Enter a typical size." }).positive({ error: "The typical size must be above zero." }).max(MAX_QUANTITY, { error: "That size is too large." }),
  durationHint: oneLine(text(40, "job length")),
  urgent: z.boolean(),
  bookingMode: z.enum(["visit", "job"], { error: "Choose what customers book." }),
  questions: z.array(questionInput).max(MAX_QUESTIONS, { error: `Use ${MAX_QUESTIONS} questions or fewer.` }),
};

const sameText = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

function setsQuantity(question: QuestionInput): boolean {
  if (question.type === "number") return question.role === "quantity";
  if (question.type === "select") return question.options.some((o) => o.qty !== undefined);
  return false;
}

function effectOf(input: EffectInput): PriceEffect {
  const effect: PriceEffect = {};
  if (input.qty !== undefined) effect.qty = input.qty;
  if (input.multiply !== undefined) effect.multiply = Math.round(input.multiply * 10_000) / 10_000;
  if (input.addLow !== undefined) effect.addLow = input.addLow;
  if (input.addHigh !== undefined) effect.addHigh = input.addHigh;
  return effect;
}

/** Fills missing keys from labels and drops empty optional text, so stored questions are tidy. */
function finishQuestions(input: QuestionInput[]): ServiceQuestion[] {
  const taken = new Set(input.flatMap((q) => (q.key ? [q.key] : [])));
  return input.map((q): ServiceQuestion => {
    const key = q.key ?? questionKeyFrom(q.label, taken);
    taken.add(key);
    const base = { key, label: q.label, ...(q.required ? { required: true } : {}), ...(q.help ? { help: q.help } : {}) };
    switch (q.type) {
      case "number":
        return {
          ...base,
          type: "number",
          ...(q.unit ? { unit: q.unit } : {}),
          ...(q.min !== undefined ? { min: q.min } : {}),
          ...(q.max !== undefined ? { max: q.max } : {}),
          ...(q.role ? { role: q.role } : {}),
        };
      case "select": {
        const values = new Set(q.options.flatMap((o) => (o.value ? [o.value] : [])));
        const options = q.options.map((o, i): QuestionOption => {
          const value = o.value ?? slugKeyFrom(o.label, values, `choice-${i + 1}`);
          values.add(value);
          return { value, label: o.label, ...effectOf(o) };
        });
        return { ...base, type: "select", options };
      }
      case "boolean": {
        const effect = q.whenTrue ? effectOf(q.whenTrue) : {};
        return { ...base, type: "boolean", ...(Object.keys(effect).length ? { whenTrue: effect } : {}) };
      }
      case "text":
        return { ...base, type: "text" };
    }
  });
}

export const serviceFieldsSchema = z
  .strictObject(serviceShape)
  .superRefine((s, ctx) => {
    if (s.priceHighCents < s.priceLowCents) ctx.addIssue({ code: "custom", message: "The high price must be at least the low price.", path: ["priceHighCents"] });
    const keys = new Set<string>();
    const labels = new Set<string>();
    s.questions.forEach((q, i) => {
      // The customer could not tell two identical questions or choices apart, and the answer would be ambiguous.
      const questionLabel = sameText(q.label);
      if (labels.has(questionLabel)) ctx.addIssue({ code: "custom", message: "Another question asks the same thing. Reword one of them.", path: ["questions", i, "label"] });
      labels.add(questionLabel);
      if (q.key) {
        if (keys.has(q.key)) ctx.addIssue({ code: "custom", message: "Two questions have the same key.", path: ["questions", i, "key"] });
        keys.add(q.key);
      }
      if (q.type === "select") {
        const values = new Set<string>();
        const optionLabels = new Set<string>();
        q.options.forEach((o, j) => {
          const optionLabel = sameText(o.label);
          if (optionLabels.has(optionLabel)) ctx.addIssue({ code: "custom", message: "Another choice has the same name.", path: ["questions", i, "options", j, "label"] });
          optionLabels.add(optionLabel);
          if (!o.value) return;
          if (values.has(o.value)) ctx.addIssue({ code: "custom", message: "Two choices have the same key.", path: ["questions", i, "options", j, "value"] });
          values.add(o.value);
        });
      }
    });
    const sizing = s.questions.flatMap((q, i) => (setsQuantity(q) ? [i] : []));
    for (const i of sizing.slice(1)) {
      ctx.addIssue({ code: "custom", message: "Only one question can set the quantity. Change this one or the earlier one.", path: ["questions", i] });
    }
  })
  // A job or visit is priced once, so its typical quantity is always one; the editor does not show the field for them.
  .transform((s): ServiceFields => ({ ...s, defaultQty: isSizedUnit(s.unit) ? s.defaultQty : 1, questions: finishQuestions(s.questions) }));

/** Partial update of a service, checked again as a whole once merged with what is stored. */
export const servicePatchSchema = z.strictObject({
  name: serviceShape.name.optional(),
  description: serviceShape.description.optional(),
  unit: serviceShape.unit.optional(),
  unitLabel: serviceShape.unitLabel.optional(),
  priceLowCents: serviceShape.priceLowCents.optional(),
  priceHighCents: serviceShape.priceHighCents.optional(),
  minChargeCents: serviceShape.minChargeCents.optional(),
  defaultQty: serviceShape.defaultQty.optional(),
  durationHint: serviceShape.durationHint.optional(),
  urgent: serviceShape.urgent.optional(),
  bookingMode: serviceShape.bookingMode.optional(),
  // Shape only here; the full rules run on the merged service.
  questions: z.array(z.unknown()).max(MAX_QUESTIONS, { error: `Use ${MAX_QUESTIONS} questions or fewer.` }).optional(),
  active: z.boolean().optional(),
  /** The `version` the edit was based on; omitted by quick edits that change one field. */
  ifVersion: z.iso.datetime({ error: "Reload the page and try again." }).optional(),
});

export type ServicePatch = z.infer<typeof servicePatchSchema>;

function fieldErrors(error: z.ZodError, prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = [prefix, ...issue.path.map(String)].filter(Boolean).join(".") || "_";
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

/**
 * Validates complete service fields. Errors are reported with the same field
 * paths the route body uses (`prefix`), so the editor can show each one in place.
 */
export function parseServiceFields(raw: unknown, prefix = ""): ServiceFields {
  const parsed = serviceFieldsSchema.safeParse(raw);
  if (!parsed.success) throw badRequest("Please check the highlighted fields.", fieldErrors(parsed.error, prefix));
  return parsed.data;
}
