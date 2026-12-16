import type { Metadata } from "next";
import { CalendarCheck } from "lucide-react";
import { AppointmentCard } from "@/components/bookings/appointment-card";
import { BookButton } from "@/components/bookings/book-dialog";
import { JobsHeader } from "@/components/bookings/jobs-header";
import { JobsSummary } from "@/components/bookings/jobs-summary";
import { WeekGrid } from "@/components/bookings/week-grid";
import { EmptyState } from "@/components/ui/card";
import { requireBusiness } from "@/server/auth/current";
import { bookableLeads, bookingFormContext, calendarLinks, jobsAgenda, weekView } from "@/server/booking/dashboard";

export const metadata: Metadata = { title: "Jobs" };
export const dynamic = "force-dynamic";

export default async function JobsPage(props: PageProps<"/app/jobs">) {
  const { business } = await requireBusiness("/app/jobs");
  const search = await props.searchParams;
  const view = search.view === "week" ? "week" : "list";
  const now = new Date();
  const [{ overview, groups }, leads, week] = await Promise.all([
    jobsAgenda(business, now),
    bookableLeads(business),
    view === "week" ? weekView(business, typeof search.week === "string" ? search.week : undefined, now) : null,
  ]);
  const context = bookingFormContext(business, now);

  const list = groups.length ? (
    <div className="space-y-8">
      {groups.map((group) => (
        <section key={group.key} aria-labelledby={`jobs-${group.key}`}>
          <h2 id={`jobs-${group.key}`} className="mb-3 flex items-baseline gap-2 text-lg font-extrabold tracking-tight text-ink">
            {group.label}
            <span className="tabular text-sm font-semibold text-muted">{group.items.length}</span>
          </h2>
          <ul className="space-y-3">
            {group.items.map((item) => (
              <li key={item.id}>
                <AppointmentCard appointment={item} showDay={group.key === "week" || group.key === "later"} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  ) : (
    <div className="rounded-(--radius-card) border border-line bg-surface shadow-card">
      <EmptyState
        icon={<CalendarCheck className="size-6" aria-hidden="true" />}
        title="Nothing booked yet"
        action={leads.length ? <BookButton leads={leads} context={context} label="Add appointment" /> : undefined}
      >
        {overview.bookingEnabled
          ? "When a customer picks a time from their estimate, or you book one for them, it shows up here."
          : "Book a time for a customer here, or turn on online booking so customers can pick a time from their estimate."}
      </EmptyState>
    </div>
  );

  return (
    <div className="mx-auto max-w-6xl">
      <JobsHeader leads={leads} context={context} links={calendarLinks(business)} view={view} />
      <div className="space-y-8">
        <JobsSummary overview={overview} />
        {week ? (
          <>
            <div className="hidden lg:block">
              <WeekGrid week={week} />
            </div>
            <div className="lg:hidden">{list}</div>
          </>
        ) : (
          list
        )}
      </div>
    </div>
  );
}
