import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LeadAppointmentCard } from "@/components/bookings/lead-appointment-card";
import { ActivityCard } from "@/components/leads/activity-card";
import { EstimateCard, EstimateWorkspace, ReviewBanner } from "@/components/leads/estimate-workspace";
import { FollowUpCard } from "@/components/leads/follow-up-card";
import { LeadHeader } from "@/components/leads/lead-header";
import { NotesCard } from "@/components/leads/notes-card";
import { OutcomeCard } from "@/components/leads/outcome-card";
import { RequestCard } from "@/components/leads/request-card";
import { requireBusiness } from "@/server/auth/current";
import { leadAppointment } from "@/server/booking/dashboard";
import { openLead } from "@/server/leads/dashboard";

export const metadata: Metadata = { title: "Request" };
export const dynamic = "force-dynamic";

export default async function LeadPage(props: PageProps<"/app/leads/[id]">) {
  const { id } = await props.params;
  const { business } = await requireBusiness(`/app/leads/${encodeURIComponent(id)}`);
  const lead = await openLead(business, id);
  if (!lead) notFound();
  const appointment = await leadAppointment(business, lead.id);

  const estimate = lead.estimate;
  const waitingForReview = !lead.estimating && (estimate ? estimate.status !== "sent" : lead.status === "needs_review") && !["won", "lost", "spam"].includes(lead.status);
  const range = estimate && estimate.highCents > 0 ? { lowCents: estimate.lowCents, highCents: estimate.highCents } : null;

  return (
    <div className="mx-auto max-w-6xl">
      <LeadHeader lead={lead} callIsPrimary={!waitingForReview} />
      <EstimateWorkspace
        lead={{
          id: lead.id,
          name: lead.name,
          email: lead.email,
          status: lead.status,
          estimate,
          estimating: lead.estimating,
          estimateMode: lead.estimateMode,
          estimatePath: lead.estimatePath,
          today: lead.today,
          defaultValidUntil: lead.defaultValidUntil,
        }}
      >
        {/* On phones everything stacks in order of use; on wide screens the side column holds the quick actions. */}
        <div className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_1fr] lg:gap-6">
          <div className="min-w-0 space-y-5 lg:col-start-1 lg:row-start-1">
            <ReviewBanner />
            <RequestCard lead={lead} />
            <EstimateCard />
          </div>
          <aside aria-label="Appointment, outcome and notes" className="min-w-0 space-y-5 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
            {appointment ? <LeadAppointmentCard data={appointment} bookIsPrimary={!waitingForReview} /> : null}
            <OutcomeCard id={lead.id} name={lead.name} status={lead.status} wonValueCents={lead.wonValueCents} lostReason={lead.lostReason} range={range} />
            <NotesCard leadId={lead.id} notes={lead.notes} />
            <FollowUpCard leadId={lead.id} name={lead.name} initial={lead.followUps} />
          </aside>
          <div className="min-w-0 lg:col-start-1 lg:row-start-2">
            <ActivityCard leadId={lead.id} items={lead.activity} />
          </div>
        </div>
      </EstimateWorkspace>
    </div>
  );
}
