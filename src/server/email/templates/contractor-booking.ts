import "server-only";
import type { Block } from "../blocks";
import { contractorEmail, type EmailDoc } from "../layout";
import type { EmailTemplates } from "../types";
import { addressRow, phoneRow, type DetailRow } from "./contractor";

type Booking = EmailTemplates["contractor_booking"];

const COPY: Record<Booking["change"], { subject: (d: Booking) => string; title: (d: Booking) => string; when: string }> = {
  booked: { subject: (d) => `Booked: ${d.leadName}, ${d.whenLabel}`, title: (d) => `${d.leadName} booked a time`, when: "When" },
  rescheduled: { subject: (d) => `Rescheduled: ${d.leadName}, now ${d.whenLabel}`, title: (d) => `${d.leadName} moved their appointment`, when: "New time" },
  canceled: { subject: (d) => `Canceled: ${d.leadName}, ${d.whenLabel}`, title: (d) => `The appointment with ${d.leadName} is canceled`, when: "Was" },
};

/** A visit or job was booked, moved or canceled. */
export function contractorBooking(data: Booking): EmailDoc {
  const copy = COPY[data.change];
  const rows: DetailRow[] = [
    { label: copy.when, value: [{ text: data.whenLabel, bold: true }] },
    { label: "What", value: `${data.appointmentLabel} · ${data.serviceName}` },
    ...addressRow(data.address),
    ...phoneRow(data.leadPhone),
  ];
  if (data.rangeText) rows.push({ label: "Estimate", value: data.rangeText });

  const blocks: Block[] = [{ kind: "title", text: copy.title(data) }, { kind: "rows", layout: "details", rows }];
  if (data.customerNote.trim()) blocks.push({ kind: "heading", text: "Note from the customer" }, { kind: "text", content: data.customerNote.trim() });
  blocks.push({ kind: "button", style: "primary", label: "Open this lead", url: data.leadUrl });

  return contractorEmail(data.business, {
    subject: copy.subject(data),
    preheader: [data.appointmentLabel, data.serviceName, data.address.trim()].filter(Boolean).join(" · "),
    blocks,
  });
}
