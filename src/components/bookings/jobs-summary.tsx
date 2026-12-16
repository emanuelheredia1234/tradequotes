import Link from "next/link";
import { Notice, Stat } from "@/components/ui/card";
import type { JobsOverview } from "@/lib/dto/bookings";
import { plural } from "@/lib/format";

const noticeLink = "font-semibold underline underline-offset-2";

/** The numbers that matter first, and anything stopping customers from booking. */
export function JobsSummary({ overview }: { overview: JobsOverview }) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-[1fr_1fr_2fr]">
        <Stat label="Today" value={overview.todayCount} hint={overview.todayCount === 1 ? "appointment" : "appointments"} />
        <Stat label="This week" value={overview.weekCount} hint="through Sunday" />
        <Stat
          className="col-span-2 lg:col-span-1"
          label="Next time customers can book"
          value={<span className="block text-lg leading-snug sm:text-xl">{overview.nextOpenLabel ?? (overview.bookingEnabled ? "No open times" : "Booking is off")}</span>}
          hint={overview.timezoneLabel}
        />
      </div>

      {!overview.bookingEnabled ? (
        <Notice tone="warn" title="Online booking is off">
          Customers cannot pick a time from their estimate.{" "}
          <Link href="/app/settings/booking" className={noticeLink}>
            Turn it on in booking settings
          </Link>
        </Notice>
      ) : overview.noOpenSoon ? (
        <Notice tone="warn" title="No open times in the next 48 hours">
          Customers who want someone out soon cannot book.{" "}
          <Link href="/app/settings/booking" className={noticeLink}>
            Check your hours and limits
          </Link>
        </Notice>
      ) : null}

      {overview.unmarkedCount > 0 ? (
        <Notice tone="info">
          {plural(overview.unmarkedCount, "past appointment")} {overview.unmarkedCount === 1 ? "is" : "are"} not marked as done or a no-show yet.{" "}
          <Link href="/app/jobs/past" className={noticeLink}>
            Mark {overview.unmarkedCount === 1 ? "it" : "them"}
          </Link>
        </Notice>
      ) : null}
    </div>
  );
}
