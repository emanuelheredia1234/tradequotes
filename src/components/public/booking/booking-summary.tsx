import { CalendarPlus, CheckCircle2, Clock, MapPin } from "lucide-react";
import type { BookingDto } from "@/lib/api";
import { cn } from "@/lib/cn";

/** When and where, as a definition list: the two facts a customer checks on the day. */
/** `timezoneNote` ("Times are Eastern time") matters when the customer reads it away from home or on a phone set to another zone. */
export function BookingFacts({ booking, className, timezoneNote }: { booking: BookingDto; className?: string; timezoneNote?: string }) {
  return (
    <dl className={cn("space-y-3", className)}>
      <div className="flex gap-3">
        <dt className="mt-0.5">
          <Clock className="size-5 text-(--brand-ink)" aria-hidden="true" />
          <span className="sr-only">When</span>
        </dt>
        <dd className="text-[15px] font-semibold text-ink">
          {booking.whenLabel}
          {timezoneNote ? <span className="block text-xs font-normal text-muted">{timezoneNote}</span> : null}
        </dd>
      </div>
      <div className="flex gap-3">
        <dt className="mt-0.5">
          <MapPin className="size-5 text-(--brand-ink)" aria-hidden="true" />
          <span className="sr-only">Where</span>
        </dt>
        <dd className="text-[15px] text-ink-2">{booking.address}</dd>
      </div>
    </dl>
  );
}

/** Confirmation shown on the estimate page once a time is booked. */
export function BookingConfirmed({ booking, label, ownerName, timezoneNote }: { booking: BookingDto; label: string; ownerName: string; timezoneNote?: string }) {
  return (
    <div role="status" className="animate-rise">
      <div className="flex items-center gap-2.5">
        <CheckCircle2 className="size-6 shrink-0 text-ok" aria-hidden="true" />
        <p className="text-lg font-bold text-ink">{label} booked</p>
      </div>
      <p className="mt-1 text-[15px] text-muted">{ownerName} will see you then. We emailed you a confirmation.</p>
      <BookingFacts booking={booking} timezoneNote={timezoneNote} className="mt-4 rounded-(--radius-control) bg-sunken p-4" />
      <div className="mt-4 grid gap-2">
        <a
          href={booking.googleCalendarUrl}
          rel="noopener"
          className="inline-flex h-12 items-center justify-center gap-2 rounded-(--radius-control) border border-line-strong bg-surface px-4 text-[15px] font-semibold whitespace-nowrap text-ink hover:bg-sunken"
        >
          <CalendarPlus className="size-4 text-(--brand-ink)" aria-hidden="true" />
          Add to Google Calendar
        </a>
        <a
          href={booking.managePath}
          className="inline-flex h-12 items-center justify-center rounded-(--radius-control) px-4 text-[15px] font-semibold text-(--brand-ink) underline-offset-4 hover:bg-sunken hover:underline"
        >
          Change or cancel
        </a>
      </div>
    </div>
  );
}
