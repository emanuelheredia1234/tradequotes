import "server-only";
import type { Block, Rich } from "../blocks";
import { customerEmail, type EmailDoc } from "../layout";
import type { EmailBusiness, EmailTemplates } from "../types";
import { greeting, phoneLink, questionsLine, signOff } from "./shared";

/** "Summit Roofing · (303) 555-0142": who is coming and how to reach them. */
export function businessContact(business: EmailBusiness): Rich {
  const phone = phoneLink(business.phone);
  return phone ? [`${business.name} · `, phone] : business.name;
}

/** Appointment confirmed or moved. Transactional: the appointment and how to change it, nothing else. */
export function bookingConfirmed(data: EmailTemplates["booking_confirmed"]): EmailDoc {
  const { business } = data;
  const rows: { label: string; value: Rich }[] = [
    { label: "What", value: `${data.appointmentLabel} · ${data.serviceName}` },
    { label: "When", value: [{ text: data.whenLabel, bold: true }] },
  ];
  if (data.address.trim()) rows.push({ label: "Where", value: data.address.trim() });
  if (data.visitMinutes > 0) rows.push({ label: "Length", value: `About ${data.visitMinutes} minutes` });
  rows.push({ label: "With", value: businessContact(business) });

  const blocks: Block[] = [
    greeting(data.customerFirstName),
    { kind: "title", text: data.rescheduled ? "Your appointment has moved" : "You're booked" },
    { kind: "rows", layout: "details", rows },
    { kind: "button", style: "primary", label: "Add to Google Calendar", url: data.googleCalendarUrl },
    { kind: "text", content: "Plans changed? Reschedule or cancel in one tap so the time can go to another homeowner." },
    { kind: "button", style: "secondary", label: "Reschedule or cancel", url: data.manageUrl },
  ];
  const questions = questionsLine(business, "Anything we should know before we come?");
  if (questions) blocks.push(questions);
  blocks.push(signOff(business), { kind: "text", tone: "muted", content: [{ text: "View your estimate", href: data.estimateUrl }] });

  return customerEmail(business, {
    subject: data.rescheduled
      ? `Your appointment with ${business.name} has moved: ${data.whenLabel}`
      : `Your appointment with ${business.name} is confirmed: ${data.whenLabel}`,
    preheader: `${data.appointmentLabel} for ${data.serviceName}. You can reschedule or cancel from this email.`,
    blocks,
  });
}
