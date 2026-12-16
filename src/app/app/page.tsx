import type { Metadata } from "next";
import Link from "next/link";
import { DateTime, IANAZone } from "luxon";
import { NeedsYouPanel } from "@/components/overview/needs-you";
import { PerformancePanel } from "@/components/overview/performance-panel";
import { QuickActions } from "@/components/overview/quick-actions";
import { SetupChecklist } from "@/components/overview/setup-checklist";
import { parseRange } from "@/components/overview/types";
import { Notice, PageHeader } from "@/components/ui/card";
import { requireBusiness } from "@/server/auth/current";
import { quotePath, quoteUrl, setupGaps } from "@/server/businesses/service";
import { setupProgress } from "@/server/onboarding/progress";
import { needsYou } from "@/server/overview/needs-you";
import { hasMadeAds, performance } from "@/server/overview/performance";

export const metadata: Metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

function greeting(timezone: string, name: string): string {
  const hour = DateTime.now().setZone(IANAZone.isValidZone(timezone) ? timezone : "UTC").hour;
  const part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return name ? `${part}, ${name}` : part;
}

export default async function OverviewPage(props: PageProps<"/app">) {
  const { business } = await requireBusiness("/app");
  const days = parseRange((await props.searchParams).days);
  const [progress, todo, numbers, madeAds] = await Promise.all([
    setupProgress(business),
    needsYou(business),
    performance(business, days),
    hasMadeAds(business.id),
  ]);
  const gaps = setupGaps(business);
  const showChecklist = !progress.finished && !progress.dismissed;
  const waiting = todo.unopenedCount + todo.reviewCount;
  const visits = todo.appointments.length;
  const summary = [waiting ? `${waiting} ${waiting === 1 ? "request needs" : "requests need"} you` : null, visits ? `${visits} ${visits === 1 ? "visit" : "visits"} today and tomorrow` : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      <div>
        <PageHeader title={greeting(business.timezone, business.profile.ownerName)} description={summary || "Here is what is happening with your business."} />
        {showChecklist ? null : <QuickActions quoteUrl={quoteUrl(business)} primary />}
      </div>

      {showChecklist ? (
        // During setup "Continue setup" is the one main action: on a phone the three stacked
        // shortcuts above it pushed it below the fold, so they follow the checklist instead.
        <div className="space-y-3">
          <SetupChecklist progress={progress} />
          <QuickActions quoteUrl={quoteUrl(business)} primary={false} />
        </div>
      ) : gaps.length ? (
        // The checklist already asks for these details; on their own they need saying here.
        <div className="space-y-2">
          {gaps.map((gap) => (
            <Notice key={gap} tone="warn">
              {gap}{" "}
              <Link href="/app/onboarding/details" className="font-semibold underline underline-offset-4">
                Add it now
              </Link>
            </Notice>
          ))}
        </div>
      ) : null}

      <section aria-labelledby="today-title" className="space-y-3">
        <h2 id="today-title" className="text-lg font-extrabold tracking-tight text-ink">
          Needs you
        </h2>
        <NeedsYouPanel data={todo} quoteHref={quotePath(business)} />
      </section>

      <PerformancePanel initial={numbers} hasAds={madeAds} />

      {!progress.finished && progress.dismissed ? (
        <p className="text-sm text-muted">
          Setup is {progress.doneCount} of {progress.totalCount} done.{" "}
          <Link href="/app/onboarding" className="font-semibold text-ink underline underline-offset-4">
            Continue setup
          </Link>
        </p>
      ) : null}
    </div>
  );
}
