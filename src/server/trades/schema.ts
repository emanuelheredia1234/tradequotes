import "server-only";
import { z } from "zod";
import type { TradePack } from "@/lib/types";

/** Runtime check for trade pack files, so a bad edit fails loudly at start-up instead of mispricing a job. */

const effect = {
  qty: z.number().positive().optional(),
  multiply: z.number().min(0.5).max(4).optional(),
  addLow: z.number().optional(),
  addHigh: z.number().optional(),
};

const base = {
  key: z.string().regex(/^[a-z][a-z0-9_]*$/),
  label: z.string().min(1).max(80),
  required: z.boolean().optional(),
  help: z.string().max(160).optional(),
};

const question = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("number"), unit: z.string().optional(), min: z.number().optional(), max: z.number().optional(), role: z.literal("quantity").optional() }),
  z.object({
    ...base,
    type: z.literal("select"),
    options: z
      .array(z.object({ value: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/), label: z.string().min(1).max(60), ...effect }))
      .min(2)
      .max(7),
  }),
  z.object({ ...base, type: z.literal("boolean"), whenTrue: z.object(effect).optional() }),
  z.object({ ...base, type: z.literal("text") }),
]);

const service = z
  .object({
    key: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    name: z.string().min(1).max(48),
    description: z.string().min(1).max(140),
    unit: z.enum(["job", "sqft", "linear_ft", "hour", "each", "room", "square", "cubic_yard", "visit"]),
    unitLabel: z.string().min(1).max(24),
    priceLow: z.number().positive(),
    priceHigh: z.number().positive(),
    minCharge: z.number().min(0),
    defaultQty: z.number().positive(),
    durationHint: z.string().min(1).max(40),
    urgent: z.boolean(),
    questions: z.array(question).min(1).max(4),
  })
  .refine((s) => s.priceHigh > s.priceLow, { error: "priceHigh must be greater than priceLow" });

const angleKind = z.enum(["offer", "proof", "urgency", "seasonal", "education", "before_after", "local", "pain_point"]);

export const tradePackSchema = z.object({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  name: z.string().min(1),
  customerNoun: z.string().min(1),
  aliases: z.array(z.string().min(1)).min(1),
  services: z.array(service).min(1),
  adAngles: z.array(z.object({ kind: angleKind, headline: z.string().min(1).max(38), subhead: z.string().max(70), cta: z.string().min(1).max(22) })).min(1),
  seasonalHooks: z.array(z.object({ months: z.array(z.number().int().min(1).max(12)).min(1), hook: z.string().min(1).max(70) })),
  hashtags: z.array(z.string().regex(/^#[A-Za-z0-9_]+$/)),
  trustBadges: z.array(z.string().min(1)),
  emergencyKeywords: z.array(z.string().min(1)),
  faq: z.array(z.object({ q: z.string().min(1), a: z.string().min(1) })),
});

export function parseTradePack(raw: unknown, name: string): TradePack {
  const result = tradePackSchema.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(`Trade pack "${name}" is invalid at ${issue.path.join(".") || "(root)"}: ${issue.message}`);
  }
  return result.data as TradePack;
}
