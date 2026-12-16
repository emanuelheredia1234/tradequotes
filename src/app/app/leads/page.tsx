import type { Metadata } from "next";
import Link from "next/link";
import { Inbox, SearchX } from "lucide-react";
import { LinkButton } from "@/components/ui/button";
import { EmptyState, PageHeader } from "@/components/ui/card";
import { LeadRows, LeadSearch, LeadTabs, Pager, listHref } from "@/components/leads/lead-list";
import { LEAD_TABS, type LeadListPage } from "@/lib/dto/leads";
import { requireBusiness } from "@/server/auth/current";
import { quotePath } from "@/server/businesses/service";
import { listLeads, parseListParams } from "@/server/leads/dashboard";

export const metadata: Metadata = { title: "Requests" };
export const dynamic = "force-dynamic";

function Empty({ page, quoteHref }: { page: LeadListPage; quoteHref: string }) {
  if (page.q) {
    return (
      <EmptyState
        icon={<SearchX className="size-6" aria-hidden="true" />}
        title={`No requests match “${page.q}”`}
        action={
          <LinkButton variant="secondary" href={listHref(page, { q: "" })}>
            Clear search
          </LinkButton>
        }
      >
        Search looks at the customer&apos;s name, email, phone number and the service they asked about.
      </EmptyState>
    );
  }
  if (page.spam) {
    return <EmptyState icon={<Inbox className="size-6" aria-hidden="true" />} title="Nothing marked as not real">Requests you mark as not real are kept here, out of your numbers.</EmptyState>;
  }
  const tab = LEAD_TABS.find((t) => t.key === page.tab) ?? LEAD_TABS[0];
  const nothingAtAll = page.counts.all === 0;
  return (
    <EmptyState
      icon={<Inbox className="size-6" aria-hidden="true" />}
      title={nothingAtAll ? "No quote requests yet" : tab.empty.title}
      action={
        nothingAtAll ? (
          <LinkButton href={quoteHref} target="_blank" rel="noreferrer">
            Open your quote page
          </LinkButton>
        ) : page.tab === "needs_you" ? (
          <LinkButton variant="secondary" href={listHref(page, { tab: "open" })}>
            See open requests
          </LinkButton>
        ) : undefined
      }
    >
      {nothingAtAll ? "Share your quote page with customers. Every request shows up here as soon as it is sent, with its estimate." : tab.empty.body}
    </EmptyState>
  );
}

export default async function LeadsPage(props: PageProps<"/app/leads">) {
  const { business } = await requireBusiness("/app/leads");
  const params = parseListParams(await props.searchParams);
  const page = await listLeads(business, params);
  const needsYou = page.counts.needs_you;

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Requests"
        description={needsYou ? `${needsYou} ${needsYou === 1 ? "request needs" : "requests need"} you. Customers who hear back fast book more often.` : "Quote requests from your quote page, newest first."}
      />
      <div className="space-y-4">
        <LeadSearch page={page} />
        <LeadTabs page={page} />
        {page.tab === "all" && (page.spamCount > 0 || page.spam) ? (
          <p className="text-sm">
            <Link href={listHref(page, { spam: !page.spam })} className="inline-flex min-h-11 items-center font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink sm:min-h-0">
              {page.spam ? "Back to all requests" : `Show ${page.spamCount} marked as not real`}
            </Link>
          </p>
        ) : null}
        {page.spam ? <h2 className="text-base font-bold text-ink">Marked as not real</h2> : null}
        {page.rows.length ? (
          <>
            <LeadRows rows={page.rows} />
            <Pager page={page} />
          </>
        ) : (
          <div className="rounded-(--radius-card) border border-line bg-surface shadow-card">
            <Empty page={page} quoteHref={quotePath(business)} />
          </div>
        )}
      </div>
    </div>
  );
}
