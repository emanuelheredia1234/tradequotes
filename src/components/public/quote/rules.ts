import type { LeadSubmission, PublicService } from "@/lib/api";
import { normalizePhone } from "@/lib/format";
import type { ServiceQuestion } from "@/lib/types";
import type { QuoteDraft, Step } from "./draft";

/** Which step shows the field a server error names. */
export function stepOfField(field: string): Step {
  if (field.startsWith("answers.") || field === "serviceKey" || field === "customService") return 1;
  if (["postalCode", "timing", "description", "photoIds", "draftKey"].includes(field)) return 2;
  return 3;
}

export function parseNumber(text: string): number {
  return Number(text.replace(/[,\s]/g, ""));
}

function questionError(question: ServiceQuestion, raw: string | undefined): string | null {
  const value = raw?.trim() ?? "";
  if (!value) return question.required ? "Please answer this question." : null;
  if (question.type !== "number") return null;
  const n = parseNumber(value);
  if (!Number.isFinite(n) || n <= 0) return "Enter a number greater than zero.";
  if (!Number.isInteger(n)) return "Enter a whole number.";
  const min = question.min ?? 0;
  const max = question.max;
  if (n < min || (max !== undefined && n > max)) {
    return max === undefined ? `Enter at least ${min.toLocaleString("en-US")}.` : `Enter a number from ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")}.`;
  }
  return null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** The same checks the server makes, run before leaving a step so mistakes show where they were made. */
export function validateStep(step: Step, draft: QuoteDraft, service: PublicService | null, opts: { requirePhone: boolean }): Record<string, string> {
  const errors: Record<string, string> = {};
  if (step === 1) {
    if (!service && !draft.other) errors.serviceKey = "Choose what you need help with.";
    if (draft.other && draft.customService.trim().length < 2) errors.customService = "Tell us in a few words what you need.";
    for (const question of service?.questions ?? []) {
      const message = questionError(question, draft.answers[question.key]);
      if (message) errors[`answers.${question.key}`] = message;
    }
  } else if (step === 2) {
    if (!/^\d{5}$/.test(draft.postalCode.trim())) errors.postalCode = "Enter a 5-digit ZIP code.";
    if (draft.other && draft.description.trim().length < 3) errors.description = "Describe the job so we can price it.";
  } else {
    if (draft.name.trim().length < 2) errors.name = "Enter your name.";
    if (!EMAIL.test(draft.email.trim())) errors.email = "Enter a valid email address, like name@example.com.";
    const phone = draft.phone.trim();
    if (phone && !normalizePhone(phone)) errors.phone = "Enter a valid phone number, or leave it blank.";
    if (opts.requirePhone && !normalizePhone(phone)) errors.phone = "Enter a phone number so we can reach you.";
  }
  return errors;
}

function answerValue(question: ServiceQuestion, raw: string): string | number | boolean {
  if (question.type === "number") return parseNumber(raw);
  if (question.type === "boolean") return raw === "yes";
  return raw.trim();
}

export interface SubmissionContext {
  slug: string;
  consentText: string;
  src: string | null;
  utm: LeadSubmission["utm"];
  photoIds: string[];
  visitorId: string;
  referrer: string;
  /** Value of the hidden "website" field: empty for people, filled by form-stuffing bots. */
  honeypot: string;
}

export function toSubmission(draft: QuoteDraft, service: PublicService | null, ctx: SubmissionContext): LeadSubmission {
  const answers: LeadSubmission["answers"] = {};
  for (const question of service?.questions ?? []) {
    const raw = draft.answers[question.key];
    if (raw?.trim()) answers[question.key] = answerValue(question, raw);
  }
  const phone = draft.phone.trim();
  return {
    slug: ctx.slug,
    serviceKey: draft.other ? null : (service?.key ?? null),
    ...(draft.other ? { customService: draft.customService.trim() } : {}),
    answers,
    description: draft.description.trim(),
    timing: draft.timing ?? "flexible",
    postalCode: draft.postalCode.trim(),
    name: draft.name.trim(),
    email: draft.email.trim(),
    ...(phone ? { phone } : {}),
    photoIds: ctx.photoIds,
    draftKey: draft.draftKey,
    ...(ctx.src ? { src: ctx.src } : {}),
    ...(ctx.utm && Object.keys(ctx.utm).length ? { utm: ctx.utm } : {}),
    ...(ctx.referrer ? { referrer: ctx.referrer.slice(0, 500) } : {}),
    visitorId: ctx.visitorId,
    consentText: ctx.consentText,
    website: ctx.honeypot,
    elapsedMs: Math.max(0, Date.now() - draft.openedAt),
  };
}
