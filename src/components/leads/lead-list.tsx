import Link from "next/link";
import type { CSSProperties } from "react";
import { CalendarClock, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { LinkButton } from "@/components/ui/button";
import { LEADS_PER_PAGE, LEAD_TABS, type LeadListPage, type LeadListRow, type LeadTab } from "@/lib/dto/leads";
import { formatMoney, formatRange } from "@/lib/format";
import { TIMING_LABELS } from "@/lib/labels";
import { cn } from "@/lib/cn";
import { EmergencyBadge, LeadStatusBadge, NewBadge } from "./status-badge";

/** URL of the list with some parameters changed; empty values are dropped so links stay short. */
export function listHref(current: Pick<LeadListPage, "tab" | "q" | "spam" | "page">, change: Partial<{ tab: LeadTab; q: string; spam: boolean; page: number }>): string {
  const next = { ...current, page: 1, ...change };
  const params = new URLSearchParams();
  if (next.tab !== "needs_you") params.set("tab", next.tab);
  if (next.q) params.set("q", next.q);
  if (next.spam && next.tab === "all") params.set("spam", "1");
  if (next.page > 1) params.set("page", String(next.page));
  const query = params.toString();
  return query ? `/app/leads?${query}` : "/app/leads";
}

const pill = "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-semibold transition-colors sm:h-9 sm:px-3.5";

/** Tabs that live in the query string, so the server renders each one and Back works as expected. */
export function LeadTabs({ page }: { page: LeadListPage }) {
  return (
    <nav aria-label="Request groups" className="-mx-4 flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden">
      {LEAD_TABS.map((tab) => {
        const active = tab.key === page.tab && !page.spam;
        return (
          <Link
            key={tab.key}
            href={listHref(page, { tab: tab.key, spam: false })}
            aria-current={active ? "page" : undefined}
            className={cn(pill, active ? "bg-ink text-white" : "text-ink-2 hover:bg-sunken")}
          >
            {tab.label}
            <span className={cn("tabular rounded-full px-1.5 text-xs", active ? "bg-white/20" : "bg-sunken text-muted")}>{page.counts[tab.key]}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** A plain GET form: works before any JavaScript loads, and the query ends up in the URL. */
export function LeadSearch({ page }: { page: LeadListPage }) {
  return (
    <form role="search" action="/app/leads" method="get" className="flex gap-2">
      {page.tab !== "needs_you" ? <input type="hidden" name="tab" value={page.tab} /> : null}
      {page.spam ? <input type="hidden" name="spam" value="1" /> : null}
      <label htmlFor="lead-search" className="sr-only">
        Search requests
      </label>
      <div className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
        <input
          id="lead-search"
          name="q"
          type="search"
          defaultValue={page.q}
          maxLength={80}
          placeholder="Search name, email, phone or service"
          autoComplete="off"
          enterKeyHint="search"
          className="block h-11 w-full rounded-(--radius-control) border border-line-strong bg-surface pl-10 pr-3.5 text-[15px] text-ink placeholder:text-faint hover:border-ink/35 focus:border-(--brand) focus:outline-none focus:ring-4 focus:ring-(--brand)/15"
        />
      </div>
      {/* On phones the keyboard's search key submits; the room goes to the field instead. */}
      <button type="submit" className="hidden h-11 shrink-0 rounded-(--radius-control) border border-line-strong bg-surface px-4 text-[15px] font-semibold text-ink hover:bg-sunken sm:inline-flex sm:items-center">
        Search
      </button>
    </form>
  );
}

function EstimateCell({ row }: { row: LeadListRow }) {
  if (row.status === "won" && row.wonValueCents) {
    return (
      <p className="tabular font-bold text-ink">
        {formatMoney(row.wonValueCents)} <span className="font-medium text-muted">job</span>
      </p>
    );
  }
  if (row.range) return <p className="tabular font-bold whitespace-nowrap text-ink">{formatRange(row.range.lowCents, row.range.highCents)}</p>;
  if (row.status === "estimating") return <p className="text-sm text-muted">Preparing estimate</p>;
  if (row.status === "spam" || row.status === "lost") return <p className="text-sm text-muted">No estimate</p>;
  return <p className="text-sm font-semibold text-warn">Needs your estimate</p>;
}

function Row({ row }: { row: LeadListRow }) {
  return (
    <li>
      {/* Prefetching would render the request page, and opening a request is what stamps the response time. */}
      <Link
        href={`/app/leads/${row.id}`}
        prefetch={false}
        className="group relative grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 px-4 py-4 transition-colors hover:bg-paper focus-visible:bg-paper sm:px-5 lg:grid-cols-(--lead-cols) lg:items-center lg:gap-x-5 lg:py-3.5"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn("truncate text-[15px] text-ink", row.unopened ? "font-extrabold" : "font-semibold")}>{row.name}</span>
            {row.unopened ? <NewBadge /> : null}
            {row.emergency ? <EmergencyBadge /> : null}
          </div>
          <p className="mt-0.5 truncate text-sm text-muted">{row.serviceName}</p>
        </div>

        <div className="row-span-2 self-start text-right lg:row-span-1 lg:self-auto lg:text-left">
          <div className="lg:hidden">
            <LeadStatusBadge status={row.status} />
          </div>
          <div className="mt-2 lg:mt-0">
            <EstimateCell row={row} />
          </div>
        </div>

        <div className="col-span-2 flex flex-wrap items-center gap-x-2 gap-y-1 lg:col-span-1 lg:block lg:space-y-1">
          <div className="hidden lg:block">
            <LeadStatusBadge status={row.status} />
          </div>
          {row.bookedLabel ? (
            <p className="flex items-center gap-1.5 text-sm font-medium text-ok">
              <CalendarClock className="size-4 shrink-0" aria-hidden="true" />
              {row.bookedLabel}
            </p>
          ) : null}
        </div>

        <p className="col-span-2 text-sm text-muted lg:col-span-1">
          <span>{row.sourceLabel}</span>
          <span aria-hidden="true" className="lg:hidden"> · </span>
          <span className="lg:block">{TIMING_LABELS[row.timing]}</span>
        </p>

        <div className="col-span-2 flex items-center justify-between gap-2 lg:col-span-1 lg:justify-end">
          <time dateTime={row.createdAt} className={cn("text-sm whitespace-nowrap", row.overdue ? "font-semibold text-danger" : "text-muted")}>
            {row.ago}
            {row.overdue ? <span className="sr-only"> and not opened yet</span> : null}
          </time>
          <ChevronRight className="size-5 shrink-0 text-faint transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
        </div>
      </Link>
    </li>
  );
}

export function LeadRows({ rows }: { rows: LeadListRow[] }) {
  return (
    <div
      className="overflow-hidden rounded-(--radius-card) border border-line bg-surface shadow-card"
      // One column template for the header and every row, so they line up like a table.
      style={{ "--lead-cols": "minmax(0,2fr) 11rem minmax(0,1.7fr) minmax(0,1.2fr) 8.75rem" } as CSSProperties}
    >
      <div className="hidden border-b border-line bg-paper/70 px-5 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted lg:grid lg:grid-cols-(--lead-cols) lg:gap-x-5" aria-hidden="true">
        <span>Customer</span>
        <span>Estimate</span>
        <span>Status</span>
        <span>Came from</span>
        <span>Received</span>
      </div>
      <ul className="divide-y divide-line">
        {rows.map((row) => (
          <Row key={row.id} row={row} />
        ))}
      </ul>
    </div>
  );
}

export function Pager({ page }: { page: LeadListPage }) {
  if (page.pageCount <= 1) return null;
  const first = (page.page - 1) * LEADS_PER_PAGE + 1;
  const last = Math.min(page.total, page.page * LEADS_PER_PAGE);
  return (
    <nav aria-label="Pages" className="mt-4 flex items-center justify-between gap-3">
      <p className="text-sm text-muted">
        {first}–{last} of {page.total}
      </p>
      <div className="flex gap-2">
        {page.page > 1 ? (
          <LinkButton variant="secondary" href={listHref(page, { page: page.page - 1 })} icon={<ChevronLeft className="size-4" aria-hidden="true" />}>
            Newer
          </LinkButton>
        ) : null}
        {page.page < page.pageCount ? (
          <LinkButton variant="secondary" href={listHref(page, { page: page.page + 1 })}>
            Older
            <ChevronRight className="size-4" aria-hidden="true" />
          </LinkButton>
        ) : null}
      </div>
    </nav>
  );
}
