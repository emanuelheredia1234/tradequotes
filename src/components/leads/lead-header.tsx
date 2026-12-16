import Link from "next/link";
import { ArrowLeft, Mail, Phone } from "lucide-react";
import { buttonClass } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import type { LeadDetail } from "@/lib/dto/leads";
import { firstName, formatPhone } from "@/lib/format";
import { EmergencyBadge, LeadStatusBadge } from "./status-badge";

/** Who it is and the fastest ways to reach them. Calling first is what wins jobs. */
export function LeadHeader({ lead, callIsPrimary }: { lead: LeadDetail; callIsPrimary: boolean }) {
  return (
    <header className="space-y-4">
      <Link href="/app/leads" className="-ml-1 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-sm font-semibold text-ink-2 hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden="true" />
        All requests
      </Link>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-extrabold tracking-tight text-ink sm:text-[28px]">{lead.name}</h1>
          <LeadStatusBadge status={lead.status} />
          {lead.emergency ? <EmergencyBadge /> : null}
        </div>
        <p className="text-[15px] text-muted">
          {lead.serviceName} · {lead.receivedAgo} · from {lead.sourceLabel}
        </p>
        <p className="text-sm text-muted">
          <span className="break-all">{lead.email}</span>
        </p>
      </div>
      {lead.emergency ? (
        <Notice tone="danger" title="This may be an emergency">
          The request mentions something that can be a safety risk. Call {lead.phone ? "them" : "or email them"} before anything else.
        </Notice>
      ) : null}
      <div className="grid gap-2 sm:flex sm:flex-wrap">
        {lead.phoneHref ? (
          <a href={lead.phoneHref} className={buttonClass({ variant: callIsPrimary || lead.emergency ? "primary" : "secondary", size: "lg", className: "sm:h-11 sm:text-[15px]" })}>
            <Phone className="size-5 sm:size-4" aria-hidden="true" />
            Call {formatPhone(lead.phone)}
          </a>
        ) : null}
        <a href={`mailto:${lead.email}`} className={buttonClass({ variant: "secondary", size: "lg", className: "min-w-0 sm:h-11 sm:text-[15px]" })}>
          <Mail className="size-5 shrink-0 sm:size-4" aria-hidden="true" />
          <span className="truncate">Email {firstName(lead.name) || lead.email}</span>
        </a>
      </div>
      {!lead.phone ? <p className="text-sm text-muted">No phone number was given.</p> : null}
    </header>
  );
}
