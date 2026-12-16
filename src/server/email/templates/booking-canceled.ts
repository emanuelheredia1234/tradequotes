import "server-only";
import type { Block } from "../blocks";
import { customerEmail, type EmailDoc } from "../layout";
import type { EmailTemplates } from "../types";
import { greeting, questionsLine, signOff } from "./shared";

/** Appointment canceled. Transactional: says who canceled and how to get a new time. */
export function bookingCanceled(data: EmailTemplates["booking_canceled"]): EmailDoc {
  const { business } = data;
  const blocks: Block[] = [
    greeting(data.customerFirstName),
    { kind: "title", text: "Your appointment is canceled" },
    {
      kind: "text",
      content:
        data.canceledBy === "customer"
          ? `Your ${data.serviceName} appointment with ${business.name} (${data.whenLabel}) is canceled, as you asked. There is nothing else you need to do.`
          : `${business.name} had to cancel your ${data.serviceName} appointment (${data.whenLabel}). Sorry for the change of plans.`,
    },
    { kind: "button", style: "primary", label: "Pick a new time", url: data.estimateUrl },
  ];
  const questions = questionsLine(business);
  if (questions) blocks.push(questions);
  blocks.push(signOff(business));

  return customerEmail(business, {
    subject: `Canceled: your appointment with ${business.name}, ${data.whenLabel}`,
    preheader: data.canceledBy === "customer" ? "Canceled as you asked." : `${business.name} had to cancel. You can pick a new time.`,
    blocks,
  });
}
