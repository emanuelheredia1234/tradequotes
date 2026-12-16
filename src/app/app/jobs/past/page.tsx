import type { Metadata } from "next";
import { History } from "lucide-react";
import { AppointmentCard } from "@/components/bookings/appointment-card";
import { JobsHeader } from "@/components/bookings/jobs-header";
import { EmptyState } from "@/components/ui/card";
import type { Appointment } from "@/lib/dto/bookings";
import { requireBusiness } from "@/server/auth/current";
import { bookableLeads, bookingFormContext, calendarLinks, pastAppointments } from "@/server/booking/dashboard";

export const metadata: Metadata = { title: "Past jobs" };
export const dynamic = "force-dynamic";

function byDay(items: Appointment[]): { day: string; dayLabel: string; items: Appointment[] }[] {
  const days = new Map<string, { day: string; dayLabel: string; items: Appointment[] }>();
  for (const item of items) {
    const group = days.get(item.day);
    if (group) group.items.push(item);
    else days.set(item.day, { day: item.day, dayLabel: item.dayLabel, items: [item] });
  }
  return [...days.values()];
}

export default async function PastJobsPage() {
  const { business } = await requireBusiness("/app/jobs/past");
  const now = new Date();
  const [past, leads] = await Promise.all([pastAppointments(business, now), bookableLeads(business)]);
  const unmarked = past.filter((p) => p.status === "confirmed").length;

  return (
    <div className="mx-auto max-w-6xl">
      <JobsHeader leads={leads} context={bookingFormContext(business, now)} links={calendarLinks(business)} />
      {unmarked ? (
        <p className="mb-5 text-[15px] text-ink-2">
          {unmarked === 1 ? "One appointment still needs" : `${unmarked} appointments still need`} marking as done or as a no-show. It keeps your numbers right and tells you who to follow up with.
        </p>
      ) : null}
      {past.length ? (
        <div className="space-y-8">
          {byDay(past).map((day) => (
            <section key={day.day} aria-labelledby={`past-${day.day}`}>
              <h2 id={`past-${day.day}`} className="mb-3 text-base font-bold text-ink">
                {day.dayLabel}
              </h2>
              <ul className="space-y-3">
                {day.items.map((item) => (
                  <li key={item.id}>
                    <AppointmentCard appointment={item} showDay={false} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <div className="rounded-(--radius-card) border border-line bg-surface shadow-card">
          <EmptyState icon={<History className="size-6" aria-hidden="true" />} title="Nothing in the last 30 days">
            Appointments move here once their day has passed, so you can mark how each one went.
          </EmptyState>
        </div>
      )}
    </div>
  );
}
