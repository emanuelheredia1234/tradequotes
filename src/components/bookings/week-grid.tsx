import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { LinkButton } from "@/components/ui/button";
import { KIND_LABELS, type WeekView } from "@/lib/dto/bookings";
import { BOOKING_STATUS } from "@/lib/labels";
import { cn } from "@/lib/cn";

export const weekHref = (week?: string) => (week ? `/app/jobs?view=week&week=${week}` : "/app/jobs?view=week");

/** Seven day columns, Monday first. Each appointment opens its request, where it can be changed. */
export function WeekGrid({ week }: { week: WeekView }) {
  const total = week.days.reduce((sum, day) => sum + day.items.length, 0);
  return (
    <section aria-label={`Week of ${week.label}`} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-ink">
          {week.label}
          <span className="ml-2 text-sm font-medium text-muted">{total === 1 ? "1 appointment" : `${total} appointments`}</span>
        </h2>
        <div className="flex gap-2">
          {week.isCurrent ? null : (
            <LinkButton variant="ghost" size="sm" href={weekHref()}>
              This week
            </LinkButton>
          )}
          <LinkButton variant="secondary" size="sm" href={weekHref(week.previous)} aria-label="Previous week" icon={<ChevronLeft className="size-4" aria-hidden="true" />}>
            Previous
          </LinkButton>
          <LinkButton variant="secondary" size="sm" href={weekHref(week.next)} aria-label="Next week">
            Next
            <ChevronRight className="size-4" aria-hidden="true" />
          </LinkButton>
        </div>
      </div>
      <ol className="grid grid-cols-7 overflow-hidden rounded-(--radius-card) border border-line bg-surface shadow-card">
        {week.days.map((day) => (
          <li key={day.day} className={cn("min-h-72 min-w-0 border-line not-last:border-r", day.isToday && "bg-brand-soft/40")}>
            <h3 className={cn("border-b border-line px-2.5 py-2 text-sm leading-tight", day.isToday ? "text-ink" : "text-ink-2")}>
              <span className="block font-bold">
                {day.weekday}
                {day.isToday ? <span className="font-semibold text-(--brand-strong)"> · Today</span> : null}
              </span>
              <span className="tabular block">{day.dateLabel}</span>
            </h3>
            {day.items.length ? (
              <ul className="space-y-1.5 p-1.5">
                {day.items.map((item) => (
                  <li key={item.id}>
                    <Link
                      href={`/app/leads/${item.leadId}`}
                      prefetch={false}
                      className={cn(
                        "block rounded-lg border-l-4 bg-paper px-2 py-1.5 text-sm transition-colors hover:bg-sunken",
                        item.kind === "job" ? "border-(--brand)" : "border-info",
                        item.status !== "confirmed" && "opacity-70",
                      )}
                    >
                      <span className="tabular block text-xs font-semibold text-ink-2">{item.timeLabel}</span>
                      <span className="block truncate font-semibold text-ink">{item.customerName}</span>
                      <span className="block truncate text-xs text-muted">{item.status === "confirmed" ? KIND_LABELS[item.kind] : BOOKING_STATUS[item.status].label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="sr-only">Nothing booked</p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
