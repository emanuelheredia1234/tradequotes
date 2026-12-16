"use client";

import { Check, CircleCheck, Hourglass, Mail } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { EstimateDto, EstimateView } from "@/lib/api";
import { api, errorText } from "@/lib/client/api";
import { cn } from "@/lib/cn";
import { formatMoney, formatRange } from "@/lib/format";
import { usePoll } from "@/components/ui/use-poll";
import { PhotoPicker, uploadWithProgress, usePhotoUploads } from "../photo-uploads";

/** Calm waiting state that polls until the estimate is ready, then re-renders the page from the server. */
export function Estimating({ token, serviceName, businessName }: { token: string; serviceName: string; businessName: string }) {
  const router = useRouter();
  const [slow, setSlow] = useState(false);
  usePoll<EstimateView>(`/api/public/leads/${token}`, {
    enabled: true,
    intervalMs: 1500,
    maxIntervalMs: 8000,
    done: (view) => view.status !== "estimating",
    // The server render counts the customer's first look at the estimate; the poll itself never does.
    onData: (view) => {
      if (view.status !== "estimating") router.refresh();
    },
  });

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 40_000);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div role="status" aria-live="polite" className="py-2">
      <div className="flex items-center gap-3">
        <span className="relative flex size-11 shrink-0 items-center justify-center rounded-full bg-(--brand-soft) text-(--brand-ink)">
          <span className="absolute inset-0 animate-ping rounded-full bg-(--brand-soft) opacity-70 motion-reduce:hidden" aria-hidden="true" />
          <Hourglass className="relative size-5" aria-hidden="true" />
        </span>
        <div>
          <h2 className="text-lg font-bold text-ink">Preparing your estimate</h2>
          <p className="text-[15px] text-muted">{serviceName}</p>
        </div>
      </div>
      <div className="mt-5 space-y-2.5" aria-hidden="true">
        <div className="h-9 w-2/3 animate-pulse rounded-lg bg-sunken" />
        <div className="h-4 w-full animate-pulse rounded bg-sunken" />
        <div className="h-4 w-5/6 animate-pulse rounded bg-sunken" />
      </div>
      <p className="mt-5 text-[15px] text-ink-2">
        {slow
          ? `This is taking longer than usual. You can leave this page: we will email your estimate as soon as it is ready.`
          : `${businessName} is working out your price range from your answers. This usually takes a few seconds.`}
      </p>
    </div>
  );
}

/** The price, with good / better / best options when the price book has them. */
export function PriceCard({
  token,
  estimate,
  ownerName,
  serviceName,
  preview = false,
}: {
  token: string;
  estimate: EstimateDto;
  ownerName: string;
  serviceName: string;
  /** The contractor looking at their customer's page: options can be compared, but the customer's choice stays as it is. */
  preview?: boolean;
}) {
  const [tier, setTier] = useState<string | null>(estimate.selectedTier);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [message, setMessage] = useState("");
  const chosen = estimate.tiers.find((t) => t.key === tier) ?? null;
  const low = chosen?.totalLowCents ?? estimate.lowCents;
  const high = chosen?.totalHighCents ?? estimate.highCents;

  async function choose(key: string) {
    if (key === tier || saving === "saving") return;
    const previous = tier;
    setTier(key);
    if (preview) {
      setSaving("saved");
      setMessage("Preview only: your customer's choice is not changed.");
      return;
    }
    setSaving("saving");
    setMessage("");
    try {
      await api(`/api/public/leads/${token}/tier`, { body: { tierKey: key } });
      setSaving("saved");
      setMessage(`${ownerName} will see that you are interested in this option.`);
    } catch (err) {
      setTier(previous);
      setSaving("error");
      setMessage(`${errorText(err)} Your earlier choice is kept.`);
    }
  }

  return (
    <div>
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">{estimate.ballpark ? "Ballpark online estimate" : "Online estimate"}</h2>
      {/* Sized to the screen so a typical range stays on one line on a phone; each figure stays whole if it must wrap. */}
      <p className="tabular mt-1 text-[clamp(1.75rem,7.6vw,3rem)] leading-tight font-extrabold tracking-tight text-ink">
        <Range low={low} high={high} />
      </p>
      <p className="mt-2 text-[15px] text-ink-2">
        {chosen ? `${chosen.label} · ` : ""}
        {serviceName}
      </p>
      <p className="mt-3 rounded-(--radius-control) bg-sunken px-3.5 py-2.5 text-sm leading-relaxed text-ink-2">
        {estimate.ballpark
          ? `This is an online estimate, not a contract or a final quote. The range is wide because some details need a look in person; ${ownerName} confirms the exact price after a visit.`
          : `This is an online estimate, not a contract or a final quote. ${ownerName} confirms the exact price after a visit.`}
      </p>
      {estimate.summary ? <p className="mt-4 text-[15px] leading-relaxed text-ink">{estimate.summary}</p> : null}

      {estimate.tiers.length > 1 ? (
        <fieldset className="mt-6">
          <legend className="mb-2.5 text-[15px] font-bold text-ink">Choose an option</legend>
          <div className="grid gap-2.5">
            {estimate.tiers.map((t) => {
              const active = t.key === tier;
              return (
                <label
                  key={t.key}
                  className={cn(
                    "flex min-h-16 cursor-pointer items-center gap-3 rounded-(--radius-control) border bg-surface px-4 py-3 transition-[border-color,background-color] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-(--brand)",
                    active ? "border-(--brand-ink) bg-(--brand-soft) shadow-[inset_0_0_0_1px_var(--brand-ink)]" : "border-line-strong hover:border-ink/40",
                  )}
                >
                  <input type="radio" name="tier" value={t.key} checked={active} onChange={() => void choose(t.key)} className="sr-only" />
                  <span
                    aria-hidden="true"
                    className={cn("flex size-5 shrink-0 items-center justify-center rounded-full border-2", active ? "border-(--brand-ink) bg-(--brand-ink) text-white" : "border-line-strong")}
                  >
                    {active ? <Check className="size-3" strokeWidth={3.5} /> : null}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <span className="min-w-0">
                      <span className="block text-[15px] font-semibold text-ink">{t.label}</span>
                      {t.selected ? <span className="block text-sm text-muted">What you picked on the form</span> : null}
                    </span>
                    <span className="tabular shrink-0 text-[15px] font-bold text-ink sm:text-right">{formatRange(t.totalLowCents, t.totalHighCents)}</span>
                  </span>
                </label>
              );
            })}
          </div>
          <p aria-live="polite" className={cn("mt-2 min-h-5 text-sm", saving === "error" ? "font-medium text-danger" : "text-muted")}>
            {saving === "saving" ? "Saving your choice…" : message}
          </p>
        </fieldset>
      ) : null}
    </div>
  );
}

function Range({ low, high }: { low: number; high: number }) {
  if (low === high) return <span className="whitespace-nowrap">{formatMoney(low)}</span>;
  return (
    <>
      <span className="whitespace-nowrap">{formatMoney(low)} –</span> <span className="whitespace-nowrap">{formatMoney(high)}</span>
    </>
  );
}

function ListSection({ title, items, icon }: { title: string; items: string[]; icon: "check" | "dot" }) {
  if (!items.length) return null;
  return (
    <section>
      <h3 className="text-[15px] font-bold text-ink">{title}</h3>
      <ul className="mt-2 space-y-1.5">
        {items.map((item) => (
          <li key={item} className="flex gap-2.5 text-[15px] leading-snug text-ink-2">
            {icon === "check" ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden="true" /> : <span className="mt-2 size-1.5 shrink-0 rounded-full bg-faint" aria-hidden="true" />}
            {item}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Everything behind the number: the answers it came from, what it covers, what can move it. */
export function EstimateDetails({ estimate, businessName }: { estimate: EstimateDto; businessName: string }) {
  return (
    <div className="space-y-6">
      {estimate.basedOn.length ? (
        <section>
          <h3 className="text-[15px] font-bold text-ink">Based on what you told us</h3>
          <dl className="mt-2 divide-y divide-line rounded-(--radius-control) border border-line">
            {estimate.basedOn.map((answer) => (
              <div key={answer.key} className="flex flex-col gap-0.5 px-3.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                <dt className="text-sm text-muted">{answer.label}</dt>
                <dd className="text-sm font-semibold text-ink sm:text-right">{answer.display}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      <ListSection title="What is included" items={estimate.included} icon="check" />
      <ListSection title="What can change the price" items={estimate.canChange} icon="dot" />
      <ListSection title="Assumptions" items={estimate.assumptions} icon="dot" />
      {estimate.timeline ? (
        <section>
          <h3 className="text-[15px] font-bold text-ink">Timeline</h3>
          <p className="mt-1.5 text-[15px] leading-relaxed text-ink-2">{estimate.timeline}</p>
        </section>
      ) : null}
      <div className="space-y-2 border-t border-line pt-4 text-sm leading-relaxed text-muted">
        {estimate.validUntilLabel ? (
          <p>
            Estimate valid until <span className="font-semibold text-ink-2">{estimate.validUntilLabel}</span>.
          </p>
        ) : null}
        {estimate.disclaimer ? <p>{estimate.disclaimer}</p> : null}
        <p>Worked out automatically from your answers and {businessName}&rsquo;s prices.</p>
      </div>
    </div>
  );
}

/** The business will price this one by hand; say so plainly and keep booking open. */
export function InReview({ ownerName, serviceName, bookingOpen }: { ownerName: string; serviceName: string; bookingOpen: boolean }) {
  return (
    <div className="flex gap-3">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-(--brand-soft) text-(--brand-ink)">
        <Mail className="size-5" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <h2 className="text-lg font-bold text-ink">{ownerName} will email your exact estimate</h2>
        {/* The service may be the customer's own words ("Something else"), so it is shown as given, not built into a sentence. */}
        <p className="mt-0.5 text-[15px] font-semibold break-words text-ink-2">{serviceName}</p>
        <p className="mt-1 text-[15px] leading-relaxed text-ink-2">
          This job needs a closer look than an online price allows, so {ownerName} is pricing it personally.
          {bookingOpen ? " You can already pick a time for a visit." : ""}
        </p>
      </div>
    </div>
  );
}

/** Photos after the fact, straight onto the request. */
export function AddPhotos({ token, ownerName, existing, preview = false }: { token: string; ownerName: string; existing: number; preview?: boolean }) {
  const room = Math.max(0, 8 - existing);
  const uploads = usePhotoUploads({
    max: room,
    upload: (file, onProgress) => {
      const form = new FormData();
      form.set("file", file);
      return uploadWithProgress(`/api/public/leads/${token}/photos`, form, onProgress);
    },
  });
  const added = uploads.items.filter((i) => i.status === "done").length;
  const total = existing + added;
  return (
    <div>
      <p className="text-[15px] text-muted">
        {total ? `${total} ${total === 1 ? "photo" : "photos"} shared so far. ` : ""}
        Photos of the area help {ownerName} prepare for the visit and price the job closely. Only {ownerName} sees them.
      </p>
      <div className="mt-4">
        {preview ? (
          <p className="text-sm text-muted">Preview only: your customer adds photos here. Their photos are in the request on your dashboard.</p>
        ) : room ? (
          <PhotoPicker uploads={uploads} max={room} inputId="estimate-photos" />
        ) : (
          <p className="text-sm text-muted">You have shared the most photos one request can have.</p>
        )}
      </div>
    </div>
  );
}
