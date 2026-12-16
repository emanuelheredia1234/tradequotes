import Link from "next/link";
import { CalendarClock, ChevronRight } from "lucide-react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import type { LeadAppointment } from "@/lib/dto/bookings";
import { KIND_LABELS } from "@/lib/dto/bookings";
import { firstName } from "@/lib/format";
import { cn } from "@/lib/cn";
import { AppointmentActions } from "./appointment-actions";
import { AppointmentFacts, AppointmentStatus } from "./appointment-card";
import { BookButton } from "./book-dialog";

/**
 * The appointment on a request, with the same actions as the Jobs screen, or a way to book one.
 * `bookIsPrimary` is false while the estimate waits for review: sending it is then the page's one main action.
 */
export function LeadAppointmentCard({ data, bookIsPrimary = true }: { data: LeadAppointment; bookIsPrimary?: boolean }) {
  const { appointment, bookable, context } = data;
  if (!appointment && !bookable) return null;
  const bookLabel = bookable?.kindLabel === KIND_LABELS.job ? "Book the job start" : "Book a visit";

  return (
    <Card>
      <CardHeader
        title={appointment ? KIND_LABELS[appointment.kind] : "Appointment"}
        description={appointment ? undefined : "Nothing booked right now."}
        action={appointment ? <AppointmentStatus appointment={appointment} /> : undefined}
      />
      <CardBody className="space-y-4">
        {appointment ? (
          <>
            <p className="flex items-start gap-2.5">
              <CalendarClock className="mt-0.5 size-4.5 shrink-0 text-muted" aria-hidden="true" />
              <span className="text-[15px] font-semibold text-ink">
                {appointment.dayLabel} · arrives {appointment.timeLabel}
              </span>
            </p>
            <AppointmentFacts appointment={appointment} />
            <AppointmentActions appointment={appointment} />
          </>
        ) : bookable ? (
          <p className="text-[15px] leading-relaxed text-ink-2">
            Agreed a time on the phone? Book it here and {firstName(bookable.name) || "the customer"} gets a confirmation email with a calendar file.
          </p>
        ) : null}
        {bookable ? (
          <div className={cn(appointment && "border-t border-line pt-4")}>
            <BookButton leads={[bookable]} context={context} label={appointment ? "Book another time" : bookLabel} variant={appointment || !bookIsPrimary ? "secondary" : "primary"} full />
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
