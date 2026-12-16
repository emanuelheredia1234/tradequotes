import "server-only";
import type { Block } from "../blocks";
import { customerEmail, type EmailDoc } from "../layout";
import type { EmailTemplates } from "../types";
import { emergencyCallout, greeting, personAt, questionsLine, signOff, slotButtons } from "./shared";

/**
 * Sent when no price can be shown yet (the contractor reviews estimates first,
 * or the request could not be priced with confidence). It never shows a figure
 * and never promises when the estimate will arrive.
 */
export function requestReceived(data: EmailTemplates["request_received"]): EmailDoc {
  const { business, serviceName } = data;
  const slots = data.bookingEnabled ? slotButtons(data.slots) : [];

  const blocks: Block[] = [];
  if (data.emergency) blocks.push(emergencyCallout(business));
  blocks.push(
    greeting(data.customerFirstName),
    { kind: "title", text: `${business.name} has your ${serviceName} request` },
    { kind: "text", content: `${personAt(business)} is going through the details you sent and will email your estimate personally.` },
  );
  if (slots.length) {
    blocks.push({ kind: "text", content: "Want to get on the calendar in the meantime? Pick a time for a visit:" }, ...slots);
  }
  blocks.push({
    kind: "button",
    style: "primary",
    label: data.bookingEnabled ? "See your request and pick a time" : "See your request",
    url: data.estimateUrl,
  });
  const questions = questionsLine(business, "Something to add?");
  if (questions) blocks.push(questions);
  blocks.push(signOff(business));

  return customerEmail(
    business,
    {
      subject: `${business.name} has your ${serviceName} request`,
      preheader: `${personAt(business)} will send your estimate personally.`,
      blocks,
    },
    data,
  );
}
