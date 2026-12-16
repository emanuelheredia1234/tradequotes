import "server-only";
import type { Block } from "../blocks";
import { customerEmail, type EmailDoc } from "../layout";
import { sentence } from "../html";
import type { EmailTemplates } from "../types";
import { STATUS_LINE, emergencyCallout, estimateBreakdown, estimateTerms, greeting, questionsLine, rangeOf, signOff, slotButtons, tierOptions } from "./shared";

/**
 * The estimate itself. The price leads, with one button straight under it for
 * people who decide on the figure alone; the detail and the open time slots
 * follow for everyone who reads on.
 */
export function estimateReady(data: EmailTemplates["estimate_ready"]): EmailDoc {
  const { business, estimate, serviceName } = data;
  const range = rangeOf(estimate);
  const slots = data.bookingEnabled ? slotButtons(data.slots) : [];
  const mainLabel = data.bookingEnabled ? "See your estimate and pick a time" : "See your estimate";

  const blocks: Block[] = [];
  if (data.emergency) blocks.push(emergencyCallout(business));
  blocks.push(
    greeting(data.customerFirstName),
    { kind: "text", content: estimate.summary.trim() || sentence(`Here is your online estimate for ${serviceName} from ${business.name}`) },
    { kind: "price", label: `Online estimate · ${serviceName}`, amount: range, note: STATUS_LINE },
    { kind: "button", style: "primary", label: data.bookingEnabled ? "Pick a time" : "See your estimate", url: data.estimateUrl },
    ...estimateBreakdown(estimate),
    ...tierOptions(estimate),
  );
  if (estimate.timeline.trim()) blocks.push({ kind: "text", content: [{ text: "Timeline: ", bold: true }, estimate.timeline.trim()] });
  blocks.push(...estimateTerms(estimate, business), { kind: "divider" });
  if (slots.length) blocks.push({ kind: "heading", text: "Next openings" }, ...slots);
  blocks.push({ kind: "button", style: "primary", label: mainLabel, url: data.estimateUrl });
  const questions = questionsLine(business);
  if (questions) blocks.push(questions);
  blocks.push(signOff(business));

  return customerEmail(
    business,
    {
      subject: `Your ${serviceName} estimate from ${business.name}: ${range}`,
      preheader: data.bookingEnabled
        ? `${range} for ${serviceName}. Pick a time and ${business.name} will confirm the exact price.`
        : `${range} for ${serviceName}. See what is included and what can change the price.`,
      blocks,
    },
    data,
  );
}
