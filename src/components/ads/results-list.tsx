import Link from "next/link";
import { Film, ImageIcon } from "lucide-react";
import { formatMoney } from "@/lib/format";
import type { AdResultRow } from "@/lib/dto/ads";
import { PLATFORMS } from "@/lib/labels";

function Thumb({ ad }: { ad: AdResultRow["ad"] }) {
  return (
    <span className="block h-16 w-13 shrink-0 overflow-hidden rounded-lg bg-sunken">
      {ad.thumbUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- the thumbnail is stored at display size.
        <img src={ad.thumbUrl} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
      ) : (
        <span className="flex size-full items-center justify-center text-muted">{ad.kind === "video" ? <Film className="size-4" aria-hidden="true" /> : <ImageIcon className="size-4" aria-hidden="true" />}</span>
      )}
    </span>
  );
}

const platformsOf = (row: AdResultRow) => row.platforms.map((p) => PLATFORMS[p]?.short ?? p).join(", ");

/** Numbers per post: cards on phones, a table from tablet width up. */
export function ResultsList({ rows }: { rows: AdResultRow[] }) {
  return (
    <>
      <ul className="space-y-3 md:hidden">
        {rows.map((row) => (
          <li key={row.postId} className="rounded-(--radius-card) border border-line bg-surface p-4 shadow-card">
            <Link href={`/app/ads/${row.ad.id}`} className="flex gap-3">
              <Thumb ad={row.ad} />
              <span className="min-w-0">
                <span className="line-clamp-2 text-sm font-bold text-ink">{row.ad.title}</span>
                <span className="mt-0.5 block text-sm text-muted">
                  {row.publishedLabel ?? "Not out yet"} · {platformsOf(row)}
                </span>
              </span>
            </Link>
            <dl className="mt-3 grid grid-cols-4 gap-2 text-center">
              {[
                ["Clicks", row.clicks],
                ["Requests", row.requests],
                ["Visits", row.bookings],
                ["Won", row.won],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg bg-paper px-1 py-2">
                  <dt className="text-xs text-muted">{label}</dt>
                  <dd className="tabular text-lg font-extrabold text-ink">{value}</dd>
                </div>
              ))}
            </dl>
            {row.wonCents ? <p className="mt-2 text-sm font-semibold text-ok">{formatMoney(row.wonCents)} in won jobs</p> : null}
          </li>
        ))}
      </ul>
      <div className="hidden overflow-hidden rounded-(--radius-card) border border-line bg-surface shadow-card md:block">
        <table className="w-full text-sm">
          <caption className="sr-only">Results per post</caption>
          <thead className="border-b border-line bg-paper text-left text-xs font-semibold uppercase tracking-wide text-muted">
            <tr>
              <th scope="col" className="px-4 py-3">Post</th>
              <th scope="col" className="px-3 py-3 text-right">Clicks</th>
              <th scope="col" className="px-3 py-3 text-right">Requests</th>
              <th scope="col" className="px-3 py-3 text-right">Visits booked</th>
              <th scope="col" className="px-3 py-3 text-right">Jobs won</th>
              <th scope="col" className="px-4 py-3 text-right">Won value</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => (
              <tr key={row.postId}>
                <td className="px-4 py-3">
                  <Link href={`/app/ads/${row.ad.id}`} className="flex items-center gap-3 hover:underline">
                    <Thumb ad={row.ad} />
                    <span className="min-w-0">
                      <span className="line-clamp-2 font-semibold text-ink">{row.ad.title}</span>
                      <span className="block text-muted">
                        {row.publishedLabel ?? "Not out yet"} · {platformsOf(row)}
                      </span>
                    </span>
                  </Link>
                </td>
                <td className="tabular px-3 py-3 text-right">{row.clicks}</td>
                <td className="tabular px-3 py-3 text-right font-semibold text-ink">{row.requests}</td>
                <td className="tabular px-3 py-3 text-right">{row.bookings}</td>
                <td className="tabular px-3 py-3 text-right">{row.won}</td>
                <td className="tabular px-4 py-3 text-right">{row.wonCents ? formatMoney(row.wonCents) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
