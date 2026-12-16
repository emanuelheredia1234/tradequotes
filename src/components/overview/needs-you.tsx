import { AlertTriangle, CalendarClock, ChevronRight, ClipboardCheck, Inbox, PartyPopper, Siren } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, Card, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import type { Appointment, NeedsYou, WaitingLead } from "./types";

function Row({ href, children }: { href: string; children: ReactNode }) {
  return (
    <li>
      <Link href={href} className="flex min-h-14 items-center gap-3 px-5 py-3 transition-colors hover:bg-sunken focus-visible:bg-sunken">
        {children}
        <ChevronRight className="size-4 shrink-0 text-faint" aria-hidden="true" />
      </Link>
    </li>
  );
}

function LeadRow({ lead, verb }: { lead: WaitingLead; verb: string }) {
  return (
    <Row href={`/app/leads/${lead.id}`}>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 font-semibold text-ink">
          <span className="truncate">{lead.name}</span>
          {lead.emergency ? (
            <Badge tone="danger">
              <Siren className="size-3" aria-hidden="true" />
              Urgent
            </Badge>
          ) : null}
        </p>
        <p className="truncate text-sm text-muted">{lead.serviceName}</p>
      </div>
      <p className={cn("shrink-0 text-right text-sm tabular", lead.overdue ? "font-semibold text-warn" : "text-muted")}>
        {lead.overdue ? <AlertTriangle className="mr-1 inline size-3.5 align-[-2px]" aria-hidden="true" /> : null}
        {verb} {lead.waited}
      </p>
    </Row>
  );
}

function AppointmentRow({ visit }: { visit: Appointment }) {
  return (
    <Row href={`/app/leads/${visit.leadId}`}>
      <div className="w-28 shrink-0">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">{visit.day === "today" ? "Today" : "Tomorrow"}</p>
        <p className="text-sm font-bold tabular text-ink">{visit.timeLabel}</p>
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold text-ink">{visit.name}</p>
        <p className="truncate text-sm text-muted">
          {visit.kindLabel} · {visit.serviceName}
          {visit.place ? ` · ${visit.place}` : ""}
        </p>
      </div>
    </Row>
  );
}

function Section({ icon, title, count, more, children }: { icon: ReactNode; title: string; count: number; more?: { href: string; label: string } | null; children: ReactNode }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            {icon}
            {title}
            <span className="tabular rounded-full bg-sunken px-2 text-xs font-semibold text-ink-2">{count}</span>
          </span>
        }
        action={
          more ? (
            <Link href={more.href} className="inline-flex min-h-11 items-center text-sm font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink sm:min-h-0">
              {more.label}
            </Link>
          ) : null
        }
        className="py-3"
      />
      <ul className="divide-y divide-line">{children}</ul>
    </Card>
  );
}

/**
 * Today's to-do list: estimates to check, requests nobody has opened yet
 * and the visits of today and tomorrow. Empty sections are left out.
 */
export function NeedsYouPanel({ data, quoteHref }: { data: NeedsYou; quoteHref: string }) {
  const nothing = data.reviewCount === 0 && data.unopenedCount === 0 && data.appointments.length === 0;
  if (nothing) {
    return (
      <Card className="flex items-start gap-4 p-5">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-ok-soft text-ok">
          {data.noRequestsEver ? <Inbox className="size-5" aria-hidden="true" /> : <PartyPopper className="size-5" aria-hidden="true" />}
        </span>
        <div>
          <p className="font-bold text-ink">{data.noRequestsEver ? "Your first request will show up here" : "You are all caught up"}</p>
          <p className="mt-0.5 text-sm text-muted">
            {data.noRequestsEver ? (
              <>
                Share your quote page or post an ad. When someone asks for a price, they get an instant estimate and you see it here.{" "}
                <a href={quoteHref} target="_blank" rel="noopener" className="font-semibold text-ink underline underline-offset-4">
                  See your quote page
                </a>
              </>
            ) : (
              "Nothing is waiting for you. New requests and today's visits show up here."
            )}
          </p>
        </div>
      </Card>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {data.unopened.length ? (
        <Section
          icon={<Inbox className="size-4 text-brand" aria-hidden="true" />}
          title="New, not opened yet"
          count={data.unopenedCount}
          more={data.unopenedCount > data.unopened.length ? { href: "/app/leads?tab=needs_you", label: "See all" } : null}
        >
          {data.unopened.map((lead) => (
            <LeadRow key={lead.id} lead={lead} verb="Waiting" />
          ))}
        </Section>
      ) : null}
      {data.review.length ? (
        <Section
          icon={<ClipboardCheck className="size-4 text-warn" aria-hidden="true" />}
          title="Estimates to check and send"
          count={data.reviewCount}
          more={data.reviewCount > data.review.length ? { href: "/app/leads?tab=needs_you", label: "See all" } : null}
        >
          {data.review.map((lead) => (
            <LeadRow key={lead.id} lead={lead} verb="Waiting" />
          ))}
        </Section>
      ) : null}
      {data.appointments.length ? (
        <Section icon={<CalendarClock className="size-4 text-info" aria-hidden="true" />} title="Today and tomorrow" count={data.appointments.length} more={{ href: "/app/jobs", label: "Calendar" }}>
          {data.appointments.map((visit) => (
            <AppointmentRow key={visit.id} visit={visit} />
          ))}
        </Section>
      ) : null}
    </div>
  );
}
