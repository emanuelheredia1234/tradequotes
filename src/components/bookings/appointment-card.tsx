import Link from "next/link";
import { MapPin, MessageSquareText, Phone } from "lucide-react";
import { Badge } from "@/components/ui/card";
import { KIND_LABELS, type Appointment } from "@/lib/dto/bookings";
import { formatRange } from "@/lib/format";
import { BOOKING_STATUS } from "@/lib/labels";
import { cn } from "@/lib/cn";
import { AppointmentActions } from "./appointment-actions";

const linkClass = "font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink";

/** Status shown beside the time; a confirmed appointment needs no label of its own until its day has passed. */
export function AppointmentStatus({ appointment }: { appointment: Appointment }) {
  if (appointment.status === "confirmed") return null;
  const status = BOOKING_STATUS[appointment.status];
  return <Badge tone={status.tone}>{status.label}</Badge>;
}

/** Where, how to reach them and what they said: shared by the Jobs list and the request page. */
export function AppointmentFacts({ appointment, className }: { appointment: Appointment; className?: string }) {
  return (
    <div className={cn("space-y-2.5 text-[15px]", className)}>
      {appointment.address ? (
        <p className="flex items-start gap-2.5">
          <MapPin className="mt-0.5 size-4.5 shrink-0 text-muted" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-ink-2">{appointment.address}</span>
            {appointment.mapsUrl ? (
              <a href={appointment.mapsUrl} target="_blank" rel="noreferrer" className={cn(linkClass, "inline-flex min-h-11 items-center text-sm sm:min-h-0")}>
                Open in Maps<span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : null}
          </span>
        </p>
      ) : null}
      {appointment.phone ? (
        <p className="flex items-center gap-2.5">
          <Phone className="size-4.5 shrink-0 text-muted" aria-hidden="true" />
          {appointment.phoneHref ? (
            <a href={appointment.phoneHref} className={cn(linkClass, "inline-flex min-h-11 items-center sm:min-h-0")}>
              <span className="sr-only">Call </span>
              {appointment.phone}
            </a>
          ) : (
            <span className="text-ink-2">{appointment.phone}</span>
          )}
        </p>
      ) : null}
      {appointment.note ? (
        <div className="flex items-start gap-2.5 rounded-(--radius-control) bg-sunken px-3 py-2.5 text-sm">
          <MessageSquareText className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
          <p className="min-w-0 whitespace-pre-line text-ink-2">
            <span className="sr-only">Note: </span>
            {appointment.note}
          </p>
        </div>
      ) : null}
      {appointment.status === "canceled" && appointment.cancelReason ? <p className="text-sm text-muted">Reason given: {appointment.cancelReason}</p> : null}
    </div>
  );
}

/**
 * One appointment in the agenda. On phones it reads top to bottom (time,
 * customer, place, actions); on wide screens the time sits in its own column
 * so a day's appointments line up like a diary.
 */
export function AppointmentCard({ appointment, showDay }: { appointment: Appointment; showDay: boolean }) {
  const { range } = appointment;
  const dimmed = appointment.status === "canceled";
  return (
    <article
      aria-label={`${appointment.customerName}, ${appointment.dayLabel} ${appointment.timeLabel}`}
      className={cn("rounded-(--radius-card) border border-line bg-surface p-4 shadow-card sm:p-5 lg:grid lg:grid-cols-[10rem_minmax(0,1fr)] lg:gap-6", dimmed && "bg-paper")}
    >
      <div className="flex items-start justify-between gap-3 lg:block">
        <div>
          {showDay ? <p className="text-sm font-semibold text-ink-2">{appointment.dayLabel}</p> : null}
          <p className={cn("tabular text-lg font-extrabold tracking-tight whitespace-nowrap text-ink", dimmed && "text-muted line-through decoration-1")}>{appointment.timeLabel}</p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5 lg:mt-2 lg:justify-start">
          <Badge tone={appointment.kind === "job" ? "brand" : "neutral"}>{KIND_LABELS[appointment.kind]}</Badge>
          <AppointmentStatus appointment={appointment} />
        </div>
      </div>

      <div className="mt-3 min-w-0 lg:mt-0">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
          <h3 className="min-w-0 text-base font-bold text-ink">
            <Link href={`/app/leads/${appointment.leadId}`} prefetch={false} className="underline-offset-4 hover:underline">
              {appointment.customerName}
            </Link>
          </h3>
          {range ? <p className="tabular text-[15px] font-bold whitespace-nowrap text-ink">{formatRange(range.lowCents, range.highCents)}</p> : null}
        </div>
        <p className="text-sm text-muted">
          {appointment.serviceName}
          {range ? <span className="sr-only">, estimate {formatRange(range.lowCents, range.highCents)}</span> : null}
        </p>
        <AppointmentFacts appointment={appointment} className="mt-3" />
        <AppointmentActions appointment={appointment} className="mt-4 border-t border-line pt-4" />
      </div>
    </article>
  );
}
