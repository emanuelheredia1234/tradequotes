import { CheckCircle2, CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Badge, Card, CardBody, CardHeader, EmptyState } from "@/components/ui/card";
import { formatDate } from "@/lib/format";
import { RetryJobButton } from "./retry-button";
import type { SystemStatus } from "./types";

function bytes(n: number | null): string {
  if (n === null) return "–";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function ago(seconds: number): string {
  if (seconds < 120) return `${seconds} s`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

function Table({ head, children, caption }: { head: string[]; children: ReactNode; caption: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            {head.map((h, i) => (
              <th key={h} scope="col" className={i === 0 ? "px-5 py-2.5 font-semibold" : "px-3 py-2.5 text-right font-semibold last:pr-5"}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
    </div>
  );
}

const num = "tabular px-3 py-2.5 text-right text-ink-2 last:pr-5";

/** The operator's status page. Times are shown in UTC: an installation serves businesses in many zones. */
export function StatusView({ status }: { status: SystemStatus }) {
  const demo = status.features.filter((f) => !f.live).length;
  const w = status.worker;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Features" description={demo ? `${demo} running in demo or fallback mode. Set the named environment variables, then restart the app.` : "Everything runs for real."} />
        <ul className="divide-y divide-line">
          {status.features.map((f) => (
            <li key={f.key} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-5 py-3.5">
              <span className="mt-0.5">
                {f.live ? <CheckCircle2 className="size-5 text-ok" aria-hidden="true" /> : <CircleAlert className="size-5 text-warn" aria-hidden="true" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-semibold text-ink">
                  {f.label}
                  <Badge tone={f.live ? "ok" : "warn"}>{f.live ? "Live" : "Demo mode"}</Badge>
                </p>
                <p className="text-sm text-muted">{f.detail}</p>
                {!f.live ? (
                  <p className="mt-1 text-xs text-muted">
                    To turn on, set{" "}
                    {f.enableWith.map((name, i) => (
                      <span key={name}>
                        {i ? " or " : ""}
                        <code className="rounded bg-sunken px-1 py-0.5 font-mono text-ink-2">{name}</code>
                      </span>
                    ))}
                  </p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
        <Card>
          <CardHeader title="Job worker" />
          <CardBody className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <p className="text-muted">State</p>
              <p className="font-semibold text-ink">{w.running ? "Running in this process" : w.mode === "off" ? "Switched off (WORKER_MODE=off)" : "Not running"}</p>
            </div>
            <div>
              <p className="text-muted">Running now</p>
              <p className="tabular font-semibold text-ink">{w.runningJobs}</p>
            </div>
            <div>
              <p className="text-muted">Queued</p>
              <p className="tabular font-semibold text-ink">{w.queued}</p>
            </div>
            <div>
              <p className="text-muted">Overdue</p>
              <p className={w.overdue ? "tabular font-semibold text-warn" : "tabular font-semibold text-ink"}>
                {w.overdue}
                {w.oldestOverdueSeconds !== null ? ` (oldest ${ago(w.oldestOverdueSeconds)} late)` : ""}
              </p>
            </div>
          </CardBody>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader title="Database" description={status.database.driver === "postgres" ? "PostgreSQL" : "Embedded database"} />
          <Table head={["Table", "Rows", "Size"]} caption="Rows and size of key tables">
            {status.database.tables.map((t) => (
              <tr key={t.table}>
                <th scope="row" className="px-5 py-2.5 text-left font-mono text-xs font-medium text-ink">
                  {t.table}
                </th>
                <td className={num}>{t.rows.toLocaleString("en-US")}</td>
                <td className={num}>{bytes(t.bytes)}</td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <CardHeader title="Background jobs" description="All jobs on record, by type." />
        {status.jobs.length ? (
          <Table head={["Type", "Queued", "Running", "Done", "Failed"]} caption="Jobs by type and status">
            {status.jobs.map((j) => (
              <tr key={j.type}>
                <th scope="row" className="px-5 py-2.5 text-left font-mono text-xs font-medium text-ink">
                  {j.type}
                </th>
                <td className={num}>{j.queued}</td>
                <td className={num}>{j.running}</td>
                <td className={num}>{j.succeeded}</td>
                <td className={j.failed ? `${num} font-semibold text-danger` : num}>{j.failed}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <CardBody className="text-sm text-muted">No jobs have run yet.</CardBody>
        )}
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Failed jobs" description="Most recent first. Addresses, numbers and links are hidden from the errors." />
        {status.failedJobs.length ? (
          <ul className="divide-y divide-line">
            {status.failedJobs.map((j) => (
              <li key={j.id} className="flex flex-wrap items-start gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-xs font-semibold text-ink">{j.type}</p>
                  <p className="mt-0.5 break-words text-sm text-ink-2">{j.error}</p>
                  <p className="mt-0.5 text-xs text-muted">
                    {j.businessName ? `${j.businessName} · ` : ""}
                    {j.attempts} {j.attempts === 1 ? "attempt" : "attempts"}
                    {j.finishedAt ? ` · ${formatDate(new Date(j.finishedAt), "UTC")}` : ""}
                  </p>
                </div>
                <RetryJobButton jobId={j.id} type={j.type} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="No failed jobs">Jobs that fail after all their attempts show up here with a retry button.</EmptyState>
        )}
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Email delivery failures" description="Kind and error only; recipients and contents are not shown." />
        {status.emailFailures.length ? (
          <ul className="divide-y divide-line">
            {status.emailFailures.map((e) => (
              <li key={e.id} className="px-5 py-3">
                <p className="font-mono text-xs font-semibold text-ink">{e.kind}</p>
                <p className="mt-0.5 break-words text-sm text-ink-2">{e.error}</p>
                <p className="mt-0.5 text-xs text-muted">{formatDate(new Date(e.at), "UTC")}</p>
              </li>
            ))}
          </ul>
        ) : (
          <CardBody className="text-sm text-muted">No failed emails.</CardBody>
        )}
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Businesses" description={`${status.businesses.length} shown, newest first.`} />
        {status.businesses.length ? (
          <Table head={["Business", "Photos", "Requests", "Posts"]} caption="Businesses with their photo, request and post counts">
            {status.businesses.map((b) => (
              <tr key={b.id}>
                <th scope="row" className="px-5 py-2.5 text-left font-normal">
                  <a href={`/q/${b.slug}`} target="_blank" rel="noopener" className="font-semibold text-ink hover:underline">
                    {b.name}
                  </a>
                  <span className="block text-xs text-muted">
                    {b.tradeId} · since {formatDate(new Date(b.createdAt), "UTC")}
                  </span>
                </th>
                <td className={num}>{b.photos}</td>
                <td className={num}>{b.requests}</td>
                <td className={num}>{b.posts}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <CardBody className="text-sm text-muted">No businesses yet.</CardBody>
        )}
      </Card>
    </div>
  );
}
