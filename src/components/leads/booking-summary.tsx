import Link from "next/link";
import { CalendarClock, ChevronRight, MapPin, Phone } from "lucide-react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import type { BookingSummaryData } from "@/lib/dto/leads";
import { formatPhone } from "@/lib/format";

/**
 * The appointment on a request, read-only. Rescheduling and cancelling live
 * on the Jobs screen; this block is kept self-contained so that screen's
 * interactive version can take its place.
 */
export function BookingSummary({ booking }: { booking: BookingSummaryData }) {
  return (
    <Card>
      <CardHeader title={booking.kindLabel} description="Booked by the customer from their estimate." />
      <CardBody className="space-y-3 text-[15px]">
        <p className="flex items-start gap-3">
          <CalendarClock className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
          <span className="font-semibold text-ink">{booking.whenLabel}</span>
        </p>
        {booking.address ? (
          <p className="flex items-start gap-3">
            <MapPin className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
            {booking.mapsUrl ? (
              <a href={booking.mapsUrl} target="_blank" rel="noreferrer" className="text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">
                {booking.address}
                <span className="sr-only"> (opens a map in a new tab)</span>
              </a>
            ) : (
              <span>{booking.address}</span>
            )}
          </p>
        ) : null}
        {booking.phone ? (
          <p className="flex items-start gap-3">
            <Phone className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
            {booking.phoneHref ? (
              <a href={booking.phoneHref} className="text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">
                {formatPhone(booking.phone)}
              </a>
            ) : (
              <span>{formatPhone(booking.phone)}</span>
            )}
          </p>
        ) : null}
        {booking.note ? (
          <div className="rounded-(--radius-control) bg-sunken px-3.5 py-2.5 text-sm">
            <p className="font-semibold text-ink">Their note</p>
            <p className="mt-0.5 whitespace-pre-line text-ink-2">{booking.note}</p>
          </div>
        ) : null}
        <Link href="/app/jobs" className="-mx-1 flex min-h-11 items-center justify-between rounded-lg px-1 text-sm font-semibold text-ink hover:bg-sunken">
          See all appointments in Jobs
          <ChevronRight className="size-4 text-muted" aria-hidden="true" />
        </Link>
      </CardBody>
    </Card>
  );
}
