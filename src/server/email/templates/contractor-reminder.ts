import "server-only";
import { contractorEmail, type EmailDoc } from "../layout";
import type { EmailTemplates } from "../types";
import { addressRow, phoneRow } from "./contractor";

/** Reminder of an upcoming appointment, with directions and the customer's number one tap away. */
export function contractorReminder(data: EmailTemplates["contractor_reminder"]): EmailDoc {
  return contractorEmail(data.business, {
    subject: `Reminder: ${data.leadName}, ${data.whenLabel}`,
    preheader: [data.serviceName, data.address.trim()].filter(Boolean).join(" · "),
    blocks: [
      { kind: "title", text: `Coming up: ${data.serviceName} for ${data.leadName}` },
      {
        kind: "rows",
        layout: "details",
        rows: [{ label: "When", value: [{ text: data.whenLabel, bold: true }] }, ...addressRow(data.address), ...phoneRow(data.leadPhone)],
      },
      { kind: "button", style: "primary", label: "Open this lead", url: data.leadUrl },
    ],
  });
}
