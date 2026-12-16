import type { Metadata } from "next";
import { DateTime } from "luxon";
import { BookingForm } from "@/components/settings-ops/booking-form";
import { SectionIntro } from "@/components/settings-ops/section-intro";
import { requireBusiness } from "@/server/auth/current";
import { timezoneLabel } from "@/server/settings/operations";

export const metadata: Metadata = { title: "Booking" };
export const dynamic = "force-dynamic";

export default async function BookingSettingsPage() {
  const { business } = await requireBusiness("/app/settings/booking");
  const today = DateTime.now().setZone(business.timezone).toISODate() ?? new Date().toISOString().slice(0, 10);
  return (
    <div className="max-w-6xl">
      <SectionIntro title="Booking">When customers can pick a time for a visit. Check the preview before you save.</SectionIntro>
      <BookingForm booking={business.settings.booking} today={today} timezoneLabel={timezoneLabel(business.timezone)} />
    </div>
  );
}
