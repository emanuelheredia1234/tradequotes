import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Eye } from "lucide-react";
import type { SlotDto } from "@/lib/api";
import { businessForUser, currentUser } from "@/server/auth/current";
import { openSlots } from "@/server/booking/service";
import { timezoneLabel } from "@/server/settings/operations";
import { estimateView, leadByToken, slotDto } from "@/server/leads/view";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { brandStyle } from "@/components/public/brand-theme";
import { CallButton, PublicFooter, PublicHeader, RatingLine, ReviewList, UrgentCall } from "@/components/public/business";
import { BookingPanel } from "@/components/public/booking/booking-panel";
import { AddPhotos, EstimateDetails, Estimating, InReview, PriceCard } from "@/components/public/estimate/estimate-parts";

export const dynamic = "force-dynamic";

const load = cache((token: string) => leadByToken(token));

export async function generateMetadata(props: PageProps<"/e/[token]">): Promise<Metadata> {
  const { token } = await props.params;
  const found = await load(token);
  return {
    title: { absolute: found ? `Your estimate from ${found.business.name}` : "Estimate not found" },
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

export default async function EstimatePage(props: PageProps<"/e/[token]">) {
  const { token } = await props.params;
  const search = await props.searchParams;
  const found = await load(token);
  if (!found) notFound();
  const { lead, business } = found;

  // The contractor opening their own customer's estimate is a preview, never a customer view.
  const user = await currentUser();
  const preview = user ? (await businessForUser(user.id))?.id === business.id : false;
  const view = await estimateView(lead, business, { record: !preview });
  const pub = view.business;
  const owner = pub.ownerName || pub.name;

  // Email buttons link here with ?slot=<start>; honour it only while that window is still open.
  const wantedSlot = typeof search.slot === "string" ? search.slot.slice(0, 40) : null;
  let initialSlot: SlotDto | null = null;
  let slotGone = false;
  if (wantedSlot && !preview && view.booking.enabled && !view.booking.existing && view.status !== "estimating") {
    const wantedMs = new Date(wantedSlot).getTime();
    const match = (await openSlots(business)).find((s) => s.start.getTime() === wantedMs);
    if (match) initialSlot = slotDto(match);
    else slotGone = true;
  }

  const showBooking = view.booking.enabled && view.status !== "estimating";
  const hello = view.customerFirstName ? `Hi ${view.customerFirstName}, ` : "";

  return (
    <div style={brandStyle(pub.colors)} className="flex min-h-dvh flex-col">
      {preview ? (
        <p className="flex items-center justify-center gap-2 bg-ink px-4 py-2.5 text-center text-sm font-semibold text-white">
          <Eye className="size-4 shrink-0" aria-hidden="true" />
          Preview: this is what your customer sees. Your visit is not counted and nothing here is changed.
        </p>
      ) : null}
      <PublicHeader business={pub} />

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-6 pt-5 sm:px-6 lg:pt-10">
        <h1 className="mb-4 text-2xl leading-tight font-extrabold tracking-tight text-ink sm:text-[28px]">
          {hello}
          {view.status === "ready" ? "here is your estimate" : view.status === "review" ? "we have your request" : "thanks for your request"}
        </h1>

        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)] lg:gap-x-8">
          <div className="space-y-5 lg:col-start-1">
            {view.emergency ? (
              <UrgentCall business={pub} title="Is this urgent?">
                If there is a safety risk, call {pub.name} now instead of waiting for a visit.
              </UrgentCall>
            ) : null}
            <Card>
              <CardBody className="sm:p-6">
                {view.status === "estimating" ? (
                  <Estimating token={token} serviceName={view.serviceName} businessName={pub.name} />
                ) : view.status === "ready" && view.estimate ? (
                  <PriceCard token={token} estimate={view.estimate} ownerName={owner} serviceName={view.serviceName} preview={preview} />
                ) : (
                  <InReview ownerName={owner} serviceName={view.serviceName} bookingOpen={showBooking && !view.booking.existing} />
                )}
              </CardBody>
            </Card>
          </div>

          {showBooking ? (
            <section id="book" aria-labelledby="book-title" className="scroll-mt-4 lg:sticky lg:top-6 lg:col-start-2 lg:row-span-4 lg:row-start-1">
              <Card>
                <CardHeader
                  title={<span id="book-title">{view.booking.existing ? `Your ${view.booking.label.toLowerCase()}` : `Book your ${view.booking.label.toLowerCase()}`}</span>}
                  description={view.booking.existing ? undefined : `${owner} comes to see the job and confirm the price. It takes about ${view.booking.visitMinutes} minutes.`}
                />
                <CardBody>
                  <BookingPanel token={token} booking={view.booking} business={pub} contactPhone={view.contact.phone} initialSlot={initialSlot} slotGone={slotGone} preview={preview} timezoneNote={timezoneLabel(business.timezone)} />
                </CardBody>
              </Card>
            </section>
          ) : null}

          {view.status === "ready" && view.estimate ? (
            <Card className="lg:col-start-1">
              <CardHeader title="About this estimate" />
              <CardBody>
                <EstimateDetails estimate={view.estimate} businessName={pub.name} />
              </CardBody>
            </Card>
          ) : null}

          <Card className="lg:col-start-1">
            <CardHeader title={`Add photos to help ${owner} prepare`} />
            <CardBody>
              <AddPhotos token={token} ownerName={owner} existing={view.photoCount} preview={preview} />
            </CardBody>
          </Card>

          <Card className="lg:col-start-1">
            <CardHeader
              title={`Questions for ${pub.name}?`}
              description={pub.phone ? "Call, or reply to your estimate email." : "Reply to your estimate email."}
              action={<CallButton phone={pub.phone} />}
            />
            {pub.rating || pub.reviews.length ? (
              <CardBody className="space-y-4">
                {pub.rating ? <RatingLine rating={pub.rating} /> : null}
                <ReviewList reviews={pub.reviews.slice(0, 2)} />
              </CardBody>
            ) : null}
          </Card>
        </div>
      </main>
      <PublicFooter business={pub} />
    </div>
  );
}
