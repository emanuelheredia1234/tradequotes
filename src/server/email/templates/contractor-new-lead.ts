import "server-only";
import { firstName, plural } from "@/lib/format";
import type { Block } from "../blocks";
import { contractorEmail, type EmailDoc } from "../layout";
import type { EmailTemplates } from "../types";
import { phoneRow, type DetailRow } from "./contractor";

type NewLead = EmailTemplates["contractor_new_lead"];

/** Where the estimate stands, which decides what the contractor has to do next. */
function estimateStatus(data: NewLead): Block[] {
  const customer = firstName(data.leadName) || "the customer";
  if (data.estimateStatus === "sent") {
    const content = data.rangeText
      ? ["An estimate of ", { text: data.rangeText, bold: true }, ` was emailed to ${customer} automatically.`]
      : `An estimate was emailed to ${customer} automatically.`;
    return [{ kind: "text", content }];
  }
  if (data.estimateStatus === "review") {
    const range = data.rangeText ? ` (${data.rangeText})` : "";
    const blocks: Block[] = [
      {
        kind: "callout",
        tone: "notice",
        title: "Waiting for your approval",
        body: `The estimate${range} has not been sent. ${customer} was told you will send it personally.`,
      },
    ];
    if (data.reviewReasons.length) blocks.push({ kind: "heading", text: "Why it was held" }, { kind: "list", marker: "dot", items: data.reviewReasons });
    return blocks;
  }
  return [{ kind: "text", content: "No estimate has been sent yet." }];
}

function subject(data: NewLead): string {
  const who = `${data.leadName}, ${data.serviceName}`;
  // "Urgent" is only ever the customer's own situation, never a sales device.
  if (data.emergency) return `Urgent request: ${who}`;
  if (data.estimateStatus === "review") return `Needs your review: ${who}`;
  return `New request: ${who}${data.rangeText ? ` (${data.rangeText})` : ""}`;
}

/** A new quote request: who, what, when, how to reach them, and one button to the lead. */
export function contractorNewLead(data: NewLead): EmailDoc {
  const details: DetailRow[] = [
    { label: "Name", value: data.leadName },
    ...phoneRow(data.leadPhone),
    { label: "Email", value: [{ text: data.leadEmail, href: `mailto:${data.leadEmail}` }] },
    { label: "Service", value: data.serviceName },
    { label: "Timing", value: data.timingLabel },
  ];
  if (data.location.trim()) details.push({ label: "Location", value: data.location.trim() });
  if (data.sourceLabel) details.push({ label: "Came from", value: data.sourceLabel });
  if (data.photoCount > 0) details.push({ label: "Photos", value: `${plural(data.photoCount, "photo")} with the request` });

  const blocks: Block[] = [];
  if (data.emergency) {
    blocks.push({ kind: "callout", tone: "urgent", title: "Marked urgent", body: "The request describes a possible emergency. Call as soon as you can." });
  }
  // Contact details come before everything else: the first call is what wins the job.
  blocks.push({ kind: "title", text: `${data.leadName} asked for an estimate` }, { kind: "rows", layout: "details", rows: details }, ...estimateStatus(data));
  if (data.answers.length) {
    blocks.push({ kind: "heading", text: "Their answers" }, { kind: "rows", layout: "receipt", rows: data.answers.map((a) => ({ label: a.label, value: a.display })) });
  }
  if (data.description.trim()) blocks.push({ kind: "heading", text: "In their words" }, { kind: "text", content: data.description.trim() });
  blocks.push({ kind: "button", style: "primary", label: "Open this lead", url: data.leadUrl });

  return contractorEmail(data.business, {
    subject: subject(data),
    preheader: [data.serviceName, data.timingLabel, data.location.trim()].filter(Boolean).join(" · "),
    blocks,
  });
}
