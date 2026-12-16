import Link from "next/link";
import { CalendarDays, List } from "lucide-react";
import { PageHeader } from "@/components/ui/card";
import { LinkTabs } from "@/components/ui/tabs";
import type { BookableLead, BookingFormContext, CalendarLinks } from "@/lib/dto/bookings";
import { cn } from "@/lib/cn";
import { BookButton } from "./book-dialog";
import { CalendarButton } from "./calendar-dialog";
import { weekHref } from "./week-grid";

const TABS = [
  { href: "/app/jobs", label: "Upcoming", exact: true },
  { href: "/app/jobs/past", label: "Past 30 days" },
] as const;

const pill = "inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold transition-colors";

/** Title, the two actions every Jobs page offers, and the switch between upcoming and past (and, on wide screens, list and week). */
export function JobsHeader({ leads, context, links, view }: { leads: BookableLead[]; context: BookingFormContext; links: CalendarLinks; view?: "list" | "week" }) {
  return (
    <>
      <PageHeader
        title="Jobs"
        description="Estimate visits and job starts, booked by your customers or by you."
        action={
          <>
            <BookButton leads={leads} context={context} label="Add appointment" />
            <CalendarButton initial={links} />
          </>
        }
      />
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <LinkTabs tabs={TABS} label="Appointments" />
        {view ? (
          // The week grid needs seven columns of room, so the switch only appears where they fit.
          <nav aria-label="Layout" className="hidden gap-1 rounded-full bg-sunken p-1 lg:flex">
            <Link href="/app/jobs" aria-current={view === "list" ? "page" : undefined} className={cn(pill, view === "list" ? "bg-surface text-ink shadow-sm" : "text-ink-2 hover:text-ink")}>
              <List className="size-4" aria-hidden="true" />
              List
            </Link>
            <Link href={weekHref()} aria-current={view === "week" ? "page" : undefined} className={cn(pill, view === "week" ? "bg-surface text-ink shadow-sm" : "text-ink-2 hover:text-ink")}>
              <CalendarDays className="size-4" aria-hidden="true" />
              Week
            </Link>
          </nav>
        ) : null}
      </div>
    </>
  );
}
