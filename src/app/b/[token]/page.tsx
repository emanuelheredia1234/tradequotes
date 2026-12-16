import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { appointmentLabel, bookingByToken } from "@/server/booking/service";
import { publicBusiness } from "@/server/businesses/public";
import { estimatePath } from "@/server/leads/compose";
import { timezoneLabel } from "@/server/settings/operations";
import { bookingDto } from "@/server/leads/view";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { brandStyle } from "@/components/public/brand-theme";
import { CallButton, PublicFooter, PublicHeader } from "@/components/public/business";
import { ManageBooking } from "@/components/public/booking/manage-booking";

export const dynamic = "force-dynamic";

const load = cache((token: string) => bookingByToken(token));

export async function generateMetadata(props: PageProps<"/b/[token]">): Promise<Metadata> {
  const { token } = await props.params;
  const found = await load(token);
  return {
    title: { absolute: found ? `Your appointment with ${found.business.name}` : "Appointment not found" },
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

export default async function ManageBookingPage(props: PageProps<"/b/[token]">) {
  const { token } = await props.params;
  const found = await load(token);
  if (!found) notFound();
  const { booking, lead, business } = found;
  const pub = await publicBusiness(business, { photos: 0 });
  const owner = pub.ownerName || pub.name;
  const label = appointmentLabel(booking.kind, business.profile.freeEstimates);

  return (
    <div style={brandStyle(pub.colors)} className="flex min-h-dvh flex-col">
      <PublicHeader business={pub} />
      <main className="mx-auto w-full max-w-xl flex-1 space-y-5 px-4 pt-5 pb-6 sm:px-6 lg:pt-10">
        <div>
          <h1 className="text-2xl leading-tight font-extrabold tracking-tight text-ink sm:text-[28px]">Your appointment</h1>
          <p className="mt-1 text-[15px] text-muted">
            {label} with {pub.name} for {lead.serviceName.toLowerCase()}
          </p>
        </div>
        <Card>
          <CardBody className="sm:p-6">
            <ManageBooking token={token} initial={bookingDto(business, lead, booking)} label={label} ownerName={owner} estimatePath={estimatePath(lead)} timezoneNote={timezoneLabel(business.timezone)} />
          </CardBody>
        </Card>
        {pub.phone ? (
          <Card>
            <CardHeader title={`Questions for ${owner}?`} description="Call, or reply to your confirmation email." action={<CallButton phone={pub.phone} />} />
          </Card>
        ) : null}
      </main>
      <PublicFooter business={pub} />
    </div>
  );
}
