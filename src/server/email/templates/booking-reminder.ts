import "server-only";
import type { Block, Rich } from "../blocks";
import { customerEmail, type EmailDoc } from "../layout";
import { sentence } from "../html";
import type { EmailTemplates } from "../types";
import { businessContact } from "./booking-confirmed";
import { greeting, signOff } from "./shared";

/**
 * Reminder before an appointment. Transactional. It names the person who set
 * the time aside and makes rescheduling as easy as not showing up, which is
 * what turns silent no-shows into slots someone else can use. The wording
 * holds whenever the reminder goes out, so it never says "tomorrow" or "today".
 */
export function bookingReminder(data: EmailTemplates["booking_reminder"]): EmailDoc {
  const { business } = data;
  const host = business.ownerName.trim() || business.name;
  const rows: { label: string; value: Rich }[] = [{ label: "When", value: [{ text: data.whenLabel, bold: true }] }];
  if (data.address.trim()) rows.push({ label: "Where", value: data.address.trim() });
  rows.push({ label: "With", value: businessContact(business) });

  const blocks: Block[] = [
    greeting(data.customerFirstName),
    { kind: "title", text: "A reminder about your appointment" },
    { kind: "rows", layout: "details", rows },
    { kind: "text", content: `${host} has set this time aside for your ${data.serviceName}. Can't make it? Reschedule in one tap so another homeowner can take the slot.` },
    { kind: "button", style: "secondary", label: "Reschedule or cancel", url: data.manageUrl },
  ];
  if (business.replyTo) {
    blocks.push({ kind: "text", content: sentence(`Gate code, parking or pets we should know about? Reply to this email and it goes to ${business.name}`) });
  }
  blocks.push(signOff(business));

  return customerEmail(business, {
    subject: `Reminder: ${business.name}, ${data.whenLabel}`,
    preheader: `Your ${data.serviceName} appointment. Reschedule in one tap if you can't make it.`,
    blocks,
  });
}
