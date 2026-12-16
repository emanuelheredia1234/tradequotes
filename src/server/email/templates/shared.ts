import "server-only";
import { formatPhone, formatRange, telHref } from "@/lib/format";
import type { Block, Inline, Rich } from "../blocks";
import { oneLine, sentence } from "../html";
import type { EmailBusiness, EmailSlot, EstimateContent } from "../types";

/** Pieces of copy and layout that several templates share. */

/** Shown next to every price so the figure is never mistaken for an offer the contractor is bound by. */
export const STATUS_LINE = "This is an online estimate, not a contract or a final quote.";

export function howCalculated(businessName: string): string {
  return `Calculated automatically from your answers and ${businessName}'s price list.`;
}

export function rangeOf(estimate: Pick<EstimateContent, "lowCents" | "highCents">): string {
  return formatRange(estimate.lowCents, estimate.highCents);
}

/** The range for running text, held together so a line never ends on "$14,800 –" with the rest below. */
export function rangeInText(estimate: Pick<EstimateContent, "lowCents" | "highCents">): string {
  return rangeOf(estimate).replace(/ /g, "\u00a0");
}

export function greeting(firstName: string): Block {
  // The name is the customer's own input; a line break in it must not open a paragraph of its own.
  const name = oneLine(firstName);
  return { kind: "text", content: name ? `Hi ${name},` : "Hello," };
}

/** Tap-to-call link showing the number, or null when there is no usable number. */
export function phoneLink(phone: string | null): Inline | null {
  const href = telHref(phone);
  return href ? { text: formatPhone(phone), href } : null;
}

/** "Maria from Summit Roofing", or just the business when no contact name is known. */
export function personAt(business: EmailBusiness): string {
  const owner = business.ownerName.trim();
  return owner ? `${owner} from ${business.name}` : business.name;
}

/**
 * First thing in an email about a possible emergency: the fastest way to reach
 * a person. It promises no response time, because we cannot know one.
 */
export function emergencyCallout(business: EmailBusiness): Block {
  const safety = "If anyone is in danger, call 911 first.";
  const href = telHref(business.phone);
  if (href) {
    return {
      kind: "callout",
      tone: "urgent",
      title: "Is this urgent?",
      body: `Don't wait on email. Call ${business.name} directly. ${safety}`,
      action: { label: `Call ${formatPhone(business.phone)}`, url: href },
    };
  }
  const reply = business.replyTo ? `${sentence(`Reply to this email and it goes straight to ${business.name}`)} ` : "";
  return { kind: "callout", tone: "urgent", title: "Is this urgent?", body: reply + safety };
}

/**
 * How to reach a person. Replying is only offered when replies really reach
 * the contractor, and nothing is said at all when there is no way to get through.
 */
export function questionsLine(business: EmailBusiness, lead = "Questions?"): Block | null {
  const phone = phoneLink(business.phone);
  let content: Rich;
  if (business.replyTo && phone) content = [`${lead} Reply to this email or call `, phone, "."];
  else if (business.replyTo) content = `${lead} Just reply to this email.`;
  else if (phone) content = [`${lead} Call `, phone, "."];
  else return null;
  return { kind: "text", content };
}

export function signOff(business: EmailBusiness): Block {
  const owner = business.ownerName.trim();
  return { kind: "text", content: owner ? `${owner}\n${business.name}` : business.name };
}

/** Up to three openings, each a button that opens the estimate with that window already chosen. */
export function slotButtons(slots: EmailSlot[]): Block[] {
  return slots.slice(0, 3).map((slot) => ({ kind: "button", style: "secondary", label: slot.label, url: slot.url }));
}

/** What the price is based on, what it covers and what could move it. */
export function estimateBreakdown(estimate: EstimateContent): Block[] {
  const blocks: Block[] = [];
  if (estimate.basedOn.length) {
    blocks.push(
      { kind: "heading", text: "Based on what you told us" },
      { kind: "rows", layout: "receipt", rows: estimate.basedOn.map((answer) => ({ label: answer.label, value: answer.display })) },
    );
  }
  if (estimate.included.length) {
    blocks.push({ kind: "heading", text: "Included" }, { kind: "list", marker: "check", items: estimate.included });
  }
  if (estimate.canChange.length) {
    blocks.push({ kind: "heading", text: "Can change the price" }, { kind: "list", marker: "dot", items: estimate.canChange });
  }
  return blocks;
}

/**
 * Good / better / best as a small price table, cheapest first. The only label
 * is the customer's own pick: "recommended" or "most popular" would be claims
 * we have no evidence for.
 */
export function tierOptions(estimate: EstimateContent): Block[] {
  if (estimate.tiers.length < 2) return [];
  const rows = [...estimate.tiers]
    .sort((a, b) => a.totalLowCents - b.totalLowCents)
    .map((tier) => ({ label: tier.label, amount: formatRange(tier.totalLowCents, tier.totalHighCents), tag: tier.selected ? "Your choice" : null }));
  return [{ kind: "heading", text: "Your options" }, { kind: "options", rows }];
}

/** How long the estimate holds, how the price becomes final and how the figure was produced. */
export function estimateTerms(estimate: EstimateContent, business: EmailBusiness): Block[] {
  const lines = [
    estimate.validUntil ? `This estimate is valid until ${estimate.validUntil}.` : "",
    `Exact price confirmed in writing by ${business.name} after a visit.`,
    howCalculated(business.name),
    estimate.disclaimer.trim(),
  ];
  return lines.filter(Boolean).map((content) => ({ kind: "text", tone: "muted", content }));
}
