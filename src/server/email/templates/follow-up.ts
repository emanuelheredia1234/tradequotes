import "server-only";
import type { Block } from "../blocks";
import { customerEmail, type EmailDoc } from "../layout";
import { sentence } from "../html";
import type { EmailBusiness, EmailTemplates } from "../types";
import type { Review } from "@/lib/types";
import { STATUS_LINE, estimateBreakdown, estimateTerms, greeting, phoneLink, questionsLine, rangeInText, rangeOf, signOff, slotButtons, tierOptions } from "./shared";

type FollowUp = EmailTemplates["follow_up"];

interface Step {
  subject: string;
  preheader: string;
  blocks: Block[];
}

/** The estimate page is also where booking happens, so the label only promises a time when there is one to pick. */
function mainButton(data: FollowUp): Block {
  return { kind: "button", style: "primary", label: data.slots.length ? "Pick a time" : "See your estimate", url: data.estimateUrl };
}

function openings(data: FollowUp): Block[] {
  const slots = slotButtons(data.slots);
  return slots.length ? [{ kind: "heading", text: "Next openings" }, ...slots, mainButton(data)] : [mainButton(data)];
}

const REVIEW_SOURCES: Record<string, string> = { google: "Google review", facebook: "Facebook review" };

/** A real review, quoted in full: shortening it would no longer be the customer's words. */
function reviewQuote(review: Review): Block {
  const author = review.author.trim() || "A customer";
  const source = REVIEW_SOURCES[review.source.trim().toLowerCase()];
  return { kind: "quote", text: review.text, attribution: source ? `${author} · ${source}` : author, rating: review.rating };
}

/** +3 hours: a short personal note and one button. */
function questions(data: FollowUp): Step {
  const blocks: Block[] = [
    greeting(data.customerFirstName),
    { kind: "text", content: `Your ${data.serviceName} estimate (${rangeInText(data.estimate)}) is saved and ready whenever you are.` },
  ];
  const ask = questionsLine(data.business, "Anything unclear, or anything we missed?");
  if (ask) blocks.push(ask);
  blocks.push(mainButton(data));
  return { subject: "Any questions about your estimate?", preheader: `Your ${data.serviceName} estimate from ${data.business.name} is saved.`, blocks };
}

/** +1 day: what the visit involves, with proof from this contractor's own work when it exists. */
function visit(data: FollowUp): Step {
  const { business, serviceName } = data;
  const visitor = business.ownerName.trim() || business.name;
  const blocks: Block[] = [
    greeting(data.customerFirstName),
    { kind: "text", content: `Here is what happens when ${business.name} comes out for your ${serviceName}:` },
    {
      kind: "list",
      marker: "number",
      items: [
        `${visitor} looks at the job in person and checks anything that could change the price.`,
        "You can ask about materials, timing and your options.",
        `You get the exact price in writing. Your online estimate was ${rangeInText(data.estimate)}.`,
      ],
    },
  ];
  if (data.photoUrl) blocks.push({ kind: "image", url: data.photoUrl, alt: `Recent work by ${business.name}` });
  if (data.review) blocks.push(reviewQuote(data.review));
  blocks.push(...openings(data));
  return {
    subject: `What a ${serviceName} visit with ${business.name} looks like`,
    preheader: "What happens at the visit, and the next openings.",
    blocks,
  };
}

/** +3 days: the estimate again in full, so the customer can check it against other quotes. */
function included(data: FollowUp): Step {
  const { business, estimate, serviceName } = data;
  const range = rangeOf(estimate);
  return {
    subject: `What's included in your ${range} estimate`,
    preheader: `What your ${serviceName} estimate covers and what can change the price.`,
    blocks: [
      greeting(data.customerFirstName),
      { kind: "text", content: sentence(`Here is a closer look at your ${serviceName} estimate from ${business.name}`) },
      { kind: "price", label: `Online estimate · ${serviceName}`, amount: range, note: STATUS_LINE },
      ...estimateBreakdown(estimate),
      ...tierOptions(estimate),
      ...estimateTerms(estimate, business),
      mainButton(data),
    ],
  };
}

/** +7 days: last timed nudge, with an equally easy way to say "not now". */
function stillPlanning(data: FollowUp): Step {
  const { business, serviceName } = data;
  const blocks: Block[] = [
    greeting(data.customerFirstName),
    { kind: "text", content: `Your ${serviceName} estimate from ${business.name} (${rangeInText(data.estimate)}) is still here when you need it.` },
  ];
  const ask = questionsLine(business, "Want to talk it through?");
  if (ask) blocks.push(ask);
  blocks.push(
    ...openings(data),
    { kind: "text", content: "Not the right time? Tell us and these reminders stop." },
    { kind: "button", style: "secondary", label: "Not now", url: data.notNowUrl },
  );
  return { subject: `Still planning your ${serviceName}?`, preheader: `Your estimate from ${business.name} is still here. Or tell us "not now".`, blocks };
}

/** Asking for more time must name a channel that reaches the contractor. */
function extendLine(business: EmailBusiness): Block | null {
  if (business.replyTo) return { kind: "text", content: `Need more time? Reply to this email and ask ${business.name} to extend it.` };
  const phone = phoneLink(business.phone);
  return phone ? { kind: "text", content: ["Need more time? Call ", phone, ` and ask ${business.name} to extend it.`] } : null;
}

/** Two days before the estimate lapses. The date is the real one from the estimate, the only urgency we use. */
function expiry(data: FollowUp): Step {
  const { business, estimate, serviceName } = data;
  const until = estimate.validUntil;
  const blocks: Block[] = [
    greeting(data.customerFirstName),
    {
      kind: "text",
      content: until
        ? [`Your ${serviceName} estimate from ${business.name} (${rangeInText(estimate)}) is valid until `, { text: until, bold: true }, "."]
        : `Your ${serviceName} estimate from ${business.name} (${rangeInText(estimate)}) is still available.`,
    },
  ];
  const extend = extendLine(business);
  if (extend) blocks.push(extend);
  blocks.push(...openings(data));
  return {
    // Without a stored expiry date the subject must not imply one.
    subject: until ? `Your estimate is valid until ${until}` : `Your ${serviceName} estimate from ${business.name}`,
    preheader: sentence(`${rangeOf(estimate)} for ${serviceName} from ${business.name}`),
    blocks,
  };
}

const STEPS: Record<FollowUp["step"], (data: FollowUp) => Step> = { 1: questions, 2: visit, 3: included, 4: stillPlanning, expiry };

/** One step of the sequence for an estimate that has not been booked. */
export function followUp(data: FollowUp): EmailDoc {
  const step = STEPS[data.step](data);
  const blocks = [...step.blocks, signOff(data.business)];
  // Step 4 already offers "Not now" as a button; every other step gets it as a quiet link.
  if (data.step !== 4) {
    blocks.push({ kind: "text", tone: "muted", content: ["Not planning this right now? ", { text: "Stop these reminders", href: data.notNowUrl }, "."] });
  }
  return customerEmail(data.business, { ...step, blocks }, data);
}
