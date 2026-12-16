"use client";

import { BarChart3, ImageIcon, Timer } from "lucide-react";
import { useRef, useState } from "react";
import { LinkButton } from "@/components/ui/button";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Segmented } from "@/components/ui/tabs";
import { api, errorText } from "@/lib/client/api";
import { cn } from "@/lib/cn";
import { formatMoney } from "@/lib/format";
import { OVERVIEW_RANGES, type ChartDay, type OverviewRange, type Performance } from "./types";

const RANGE_OPTIONS = OVERVIEW_RANGES.map((days) => ({ value: String(days) as `${OverviewRange}`, label: `${days} days` }));

const pct = (rate: number) => `${Math.round(rate * 100)}%`;

const PREVIOUS: Record<string, string> = {
  visits: "of clicks",
  requests: "of visits",
  sent: "of requests",
  opened: "of estimates sent",
  booked: "of estimates opened",
  won: "of visits booked",
};

/**
 * Requests and bookings per day as paired bars on one axis. Bookings sit in
 * front of requests in a second colour; the legend and a table for screen
 * readers carry the same numbers.
 */
function DailyChart({ days }: { days: ChartDay[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => Math.max(d.requests, d.bookings)));
  const shown = hover === null ? null : days[hover];
  const total = days.reduce((sum, d) => ({ requests: sum.requests + d.requests, bookings: sum.bookings + d.bookings }), { requests: 0, bookings: 0 });
  const ticks = max <= 4 ? Array.from({ length: max + 1 }, (_, i) => i) : [0, Math.round(max / 2), max];

  return (
    <figure>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
        <div className="flex items-center gap-4 text-ink-2">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-brand" aria-hidden="true" />
            Requests <span className="tabular font-semibold text-ink">{total.requests}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-info" aria-hidden="true" />
            Booked <span className="tabular font-semibold text-ink">{total.bookings}</span>
          </span>
        </div>
        <p className="tabular min-h-5 text-muted" aria-hidden="true">
          {shown ? `${shown.label}: ${shown.requests} ${shown.requests === 1 ? "request" : "requests"}, ${shown.bookings} booked` : null}
        </p>
      </div>
      <div className="flex gap-2" aria-hidden="true">
        <div className="relative w-5 shrink-0 text-right text-[11px] text-faint">
          {ticks.map((t) => (
            <span key={t} className="tabular absolute right-0 -translate-y-1/2" style={{ top: `${100 - (t / max) * 100}%` }}>
              {t}
            </span>
          ))}
        </div>
        <div className="relative h-36 flex-1 border-b border-line-strong" onMouseLeave={() => setHover(null)}>
          {ticks.slice(1).map((t) => (
            <span key={t} className="absolute inset-x-0 border-t border-dashed border-line" style={{ top: `${100 - (t / max) * 100}%` }} />
          ))}
          <div className="absolute inset-0 flex items-end">
            {days.map((d, i) => (
              <div
                key={d.date}
                className={cn("relative flex h-full flex-1 items-end justify-center", hover === i && "bg-sunken")}
                onMouseEnter={() => setHover(i)}
              >
                {d.requests ? (
                  <span className="absolute bottom-0 w-[70%] max-w-4 rounded-t-[3px] bg-brand" style={{ height: `${(d.requests / max) * 100}%` }} />
                ) : null}
                {d.bookings ? (
                  <span className="absolute bottom-0 w-[38%] max-w-2 rounded-t-[3px] bg-info ring-1 ring-surface" style={{ height: `${(d.bookings / max) * 100}%` }} />
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-1.5 flex justify-between pl-7 text-[11px] text-faint" aria-hidden="true">
        <span>{days[0]?.label}</span>
        <span>{days.at(-1)?.label}</span>
      </div>
      <table className="sr-only">
        <caption>Requests and bookings per day</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Requests</th>
            <th scope="col">Booked</th>
          </tr>
        </thead>
        <tbody>
          {days
            .filter((d) => d.requests || d.bookings)
            .map((d) => (
              <tr key={d.date}>
                <th scope="row">{d.label}</th>
                <td>{d.requests}</td>
                <td>{d.bookings}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </figure>
  );
}

function EmptyNumbers({ hasAds }: { hasAds: boolean }) {
  return (
    <Card className="flex flex-col items-start gap-4 p-5 sm:flex-row sm:items-center">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-sunken text-muted">
        <BarChart3 className="size-5" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-bold text-ink">Your numbers start with your first visitors</p>
        <p className="mt-0.5 text-sm text-muted">Clicks on your ads, visits to your quote page, requests and booked visits are counted here as they happen.</p>
      </div>
      <LinkButton href="/app/ads" variant="secondary" className="w-full shrink-0 sm:w-auto">
        {hasAds ? "Post an ad" : "Make your first ads"}
      </LinkButton>
    </Card>
  );
}

export function PerformancePanel({ initial, hasAds }: { initial: Performance; hasAds: boolean }) {
  const [data, setData] = useState(initial);
  const [days, setDays] = useState<OverviewRange>(initial.days);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  async function choose(value: `${OverviewRange}`) {
    const next = Number(value) as OverviewRange;
    setDays(next);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    try {
      const reply = await api<{ performance: Performance }>(`/api/app/overview?days=${next}`, { signal: controller.signal });
      setData(reply.performance);
      // Keep the address in step so a reload shows the same period.
      window.history.replaceState(null, "", next === 30 ? "/app" : `/app?days=${next}`);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(errorText(err));
      setDays(data.days);
    } finally {
      if (request.current === controller) setLoading(false);
    }
  }

  const value = (key: string) => data.steps.find((s) => s.key === key)?.value ?? 0;

  return (
    <section aria-labelledby="numbers-title" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="numbers-title" className="text-lg font-extrabold tracking-tight text-ink">
            Your numbers
          </h2>
          <p className="text-sm text-muted" aria-live="polite">
            {loading ? "Updating…" : data.rangeLabel}
          </p>
        </div>
        <Segmented label="Period" options={RANGE_OPTIONS} value={String(days) as `${OverviewRange}`} onChange={choose} />
      </div>
      {error ? <Notice tone="danger">{error}</Notice> : null}

      <div className={cn("space-y-4 transition-opacity", loading && "opacity-60")} aria-busy={loading}>
        {data.empty ? (
          <EmptyNumbers hasAds={hasAds} />
        ) : (
          <>
            <ol className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {data.steps.map((step) => (
                <li key={step.key} className="rounded-(--radius-card) border border-line bg-surface p-4 shadow-card">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted">{step.label}</p>
                  <p className="tabular mt-1 text-2xl font-extrabold tracking-tight text-ink">{step.value.toLocaleString("en-US")}</p>
                  <p className="mt-0.5 min-h-4 text-xs text-muted">{step.rate !== null ? `${pct(step.rate)} ${PREVIOUS[step.key]}` : step.key === "clicks" ? "On links in your posts" : " "}</p>
                </li>
              ))}
              <li className="rounded-(--radius-card) border border-line bg-surface p-4 shadow-card">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">Won value</p>
                <p className="tabular mt-1 text-2xl font-extrabold tracking-tight text-ink">{formatMoney(data.wonValueCents)}</p>
                <p className="mt-0.5 text-xs text-muted">{value("won") ? `From ${value("won")} ${value("won") === 1 ? "job" : "jobs"} you marked won` : "Mark a request as won to count it"}</p>
              </li>
            </ol>
            <p className="text-xs text-muted">Requests, estimates, visits and jobs follow the requests that arrived in this period, even when they were booked later.</p>

            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
              <Card>
                <CardHeader title="Requests and booked visits per day" />
                <CardBody>
                  <DailyChart days={data.chart} />
                </CardBody>
              </Card>
              <Card>
                <CardHeader title="How fast customers hear back" description="Middle value of the period." />
                <CardBody className="space-y-4">
                  <div className="flex items-start gap-3">
                    <Timer className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
                    <div>
                      <p className="text-sm text-muted">Request to estimate</p>
                      <p className="tabular text-xl font-extrabold text-ink">{data.estimateSpeed ?? "No estimates yet"}</p>
                      {data.estimateSamples ? <p className="text-xs text-muted">From {data.estimateSamples} estimates</p> : null}
                    </div>
                  </div>
                  <div className="flex items-start gap-3">
                    <Timer className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
                    <div>
                      <p className="text-sm text-muted">Request to you opening it</p>
                      <p className="tabular text-xl font-extrabold text-ink">{data.replySpeed ?? "Nothing opened yet"}</p>
                      {data.replySamples ? <p className="text-xs text-muted">From {data.replySamples} requests</p> : null}
                    </div>
                  </div>
                </CardBody>
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
              <Card className="overflow-hidden">
                <CardHeader title="Where requests came from" />
                {data.sources.length ? (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-line text-left text-xs font-semibold uppercase tracking-wide text-muted">
                            <th scope="col" className="px-5 py-2.5 font-semibold">
                              Source
                            </th>
                            <th scope="col" className="px-2 py-2.5 text-right font-semibold">
                              Clicks
                            </th>
                            <th scope="col" className="px-2 py-2.5 text-right font-semibold">
                              Requests
                            </th>
                            <th scope="col" className="px-5 py-2.5 text-right font-semibold">
                              Booked
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {data.sources.map((s) => (
                            <tr key={s.platform}>
                              <th scope="row" className="px-5 py-3 text-left font-semibold text-ink">
                                {s.label}
                                {s.modeled ? <span className="block text-xs font-normal text-muted">{s.exact} exact, {s.modeled} estimated</span> : null}
                              </th>
                              <td className="tabular px-2 py-3 text-right text-ink-2">{s.clicks}</td>
                              <td className="tabular px-2 py-3 text-right font-semibold text-ink">{s.requests}</td>
                              <td className="tabular px-5 py-3 text-right text-ink-2">{s.booked}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="border-t border-line px-5 py-3 text-xs leading-relaxed text-muted">
                      Exact: the customer came through a post&apos;s own link. Estimated: they came through your profile link on that platform and are matched to your latest post there.
                    </p>
                  </>
                ) : (
                  <CardBody className="text-sm text-muted">No clicks or requests in this period.</CardBody>
                )}
              </Card>

              <Card className="overflow-hidden">
                <CardHeader title="Best performing posts" />
                {data.topPosts.length ? (
                  <ul className="divide-y divide-line">
                    {data.topPosts.map((post) => (
                      <li key={post.postId} className="flex items-center gap-3 px-5 py-3">
                        <div className="size-14 shrink-0 overflow-hidden rounded-lg bg-sunken">
                          {post.thumbUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={post.thumbUrl} alt="" className="size-full object-cover" loading="lazy" />
                          ) : (
                            <ImageIcon className="m-4 size-6 text-faint" aria-hidden="true" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-semibold text-ink">{post.headline}</p>
                          <p className="truncate text-xs text-muted">
                            {post.platforms.join(", ")}
                            {post.publishedLabel ? ` · ${post.publishedLabel}` : ""}
                          </p>
                        </div>
                        <div className="shrink-0 text-right text-xs text-muted">
                          <p>
                            <span className="tabular text-base font-bold text-ink">{post.requests}</span> {post.requests === 1 ? "request" : "requests"}
                          </p>
                          <p className="tabular">
                            {post.clicks} {post.clicks === 1 ? "click" : "clicks"}
                            {post.modeled ? ` · ${post.modeled} est.` : ""}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <CardBody className="text-sm text-muted">Posts that bring clicks or requests show up here.</CardBody>
                )}
              </Card>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
