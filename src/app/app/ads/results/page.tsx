import type { Metadata } from "next";
import { BarChart3 } from "lucide-react";
import { LinkButton } from "@/components/ui/button";
import { Card, EmptyState, PageHeader, Stat } from "@/components/ui/card";
import { AdsTabs } from "@/components/ads/ads-tabs";
import { ResultsList } from "@/components/ads/results-list";
import { formatMoney } from "@/lib/format";
import { requireBusiness } from "@/server/auth/current";
import { RESULT_DAYS, adResults } from "@/server/campaigns/dashboard";

export const metadata: Metadata = { title: "Results · Ads" };
export const dynamic = "force-dynamic";

const PERIOD_LABELS: Record<(typeof RESULT_DAYS)[number], string> = { 30: "Last 30 days", 90: "Last 90 days", 365: "Last year" };

export default async function AdResultsPage(props: PageProps<"/app/ads/results">) {
  const { business } = await requireBusiness("/app/ads/results");
  const { days: raw } = await props.searchParams;
  const days = RESULT_DAYS.find((d) => String(d) === raw) ?? 90;
  const page = await adResults(business, days);
  const { totals } = page;

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Ads" description="Which posts bring customers: clicks on their links, and the requests, visits and jobs that followed." />
      <AdsTabs />
      <div className="space-y-6">
        <nav aria-label="Period" className="flex flex-wrap gap-2">
          {RESULT_DAYS.map((d) => (
            <LinkButton key={d} href={`/app/ads/results?days=${d}`} size="sm" variant={d === days ? "dark" : "ghost"} aria-current={d === days ? "page" : undefined} className="h-11 rounded-full sm:h-9">
              {PERIOD_LABELS[d]}
            </LinkButton>
          ))}
        </nav>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Clicks" value={totals.clicks} hint="On the posts' own links" />
          <Stat label="Requests" value={totals.requests} hint="Quote requests from posts" />
          <Stat label="Visits booked" value={totals.bookings} />
          <Stat label="Jobs won" value={totals.won} hint={totals.wonCents ? `${formatMoney(totals.wonCents)} in work` : undefined} />
        </div>
        {page.rows.length ? (
          <>
            <ResultsList rows={page.rows} />
            <p className="text-sm text-muted">Requests include people who came through your profile links; those are counted toward the latest post on that platform.</p>
          </>
        ) : (
          <Card>
            <EmptyState icon={<BarChart3 className="size-6" aria-hidden="true" />} title="No results in this period" action={<LinkButton href="/app/ads">Post an ad</LinkButton>}>
              Once your posts go out, the clicks on them and the requests, visits and jobs they bring show up here, post by post.
            </EmptyState>
          </Card>
        )}
      </div>
    </div>
  );
}
