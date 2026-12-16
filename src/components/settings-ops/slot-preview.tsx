"use client";

import { CalendarClock, Eye } from "lucide-react";
import { useEffect, useState } from "react";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/progress";
import { ApiError, api, errorText } from "@/lib/client/api";
import type { SlotPreview } from "@/lib/dto/operations";
import type { BookingSettings } from "@/lib/types";
import { plural } from "@/lib/format";
import { cn } from "@/lib/cn";

/** The answer for one request: `key` says which inputs it belongs to, so a newer edit shows as loading. */
type Outcome = { key: string } & ({ status: "ready"; preview: SlotPreview } | { status: "invalid"; message: string } | { status: "failed"; message: string });

const DEBOUNCE_MS = 400;

/**
 * "What customers will see": the next open arrival windows for the settings
 * on screen, saved or not, worked out by the server against real bookings.
 */
export function SlotPreviewPanel({ settings, dirty }: { settings: BookingSettings; dirty: boolean }) {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [lastGood, setLastGood] = useState<SlotPreview | null>(null);
  const key = JSON.stringify(settings);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await api<{ preview: SlotPreview }>("/api/app/settings/operations/preview-slots", { method: "POST", body: JSON.parse(key) as BookingSettings, signal: controller.signal });
        setOutcome({ key, status: "ready", preview: result.preview });
        setLastGood(result.preview);
      } catch (err) {
        if (controller.signal.aborted) return;
        const invalid = err instanceof ApiError && err.status === 400;
        setOutcome(invalid ? { key, status: "invalid", message: Object.values(err.fields)[0] ?? err.message } : { key, status: "failed", message: errorText(err) });
      }
    }, DEBOUNCE_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [key]);

  const loading = outcome?.key !== key;
  const state = loading ? null : outcome;
  const preview = state?.status === "ready" ? state.preview : loading ? lastGood : null;

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <Eye className="size-[18px] text-muted" aria-hidden="true" />
            What customers will see
          </span>
        }
        description={dirty ? "With your unsaved changes." : "With your saved settings."}
      />
      <CardBody className="space-y-4" aria-live="polite" aria-busy={loading}>
        {!settings.enabled ? (
          <Notice tone="warn" title="Online booking is off">
            Customers get their estimate but are not offered times to book.
          </Notice>
        ) : null}

        {state?.status === "invalid" ? (
          <Notice tone="warn" title="Fix the marked settings">
            {state.message}
          </Notice>
        ) : state?.status === "failed" ? (
          <Notice tone="danger">{state.message}</Notice>
        ) : preview ? (
          <div className={cn("space-y-4 transition-opacity", loading && "opacity-60", !settings.enabled && "opacity-50")}>
            {preview.total === 0 ? (
              <Notice tone="danger" title="No times to offer">
                With these settings nobody can book a visit in the next {settings.maxDaysAhead} days. Check your weekly hours and time off.
              </Notice>
            ) : (
              <>
                <div>
                  <p className="text-sm text-muted">Soonest opening</p>
                  <p className="mt-0.5 text-lg font-bold tracking-tight text-ink">{preview.soonest}</p>
                  <p className="mt-1 text-sm text-muted">
                    {plural(preview.total, "open window")} on {plural(preview.openDays, "day")} in the next {plural(settings.maxDaysAhead, "day")}.
                    {preview.existingBookings ? ` ${plural(preview.existingBookings, "booked visit")} already taken into account.` : ""}
                  </p>
                </div>
                <ul className="space-y-3 border-t border-line pt-4">
                  {preview.days.map((day) => (
                    <li key={day.day}>
                      <p className="text-sm font-semibold text-ink">{day.dayLabel}</p>
                      <ul className="mt-1.5 flex flex-wrap gap-1.5">
                        {day.times.map((time) => (
                          <li key={time.start} className="rounded-full border border-line-strong bg-paper px-3 py-1 text-sm font-medium text-ink-2 tabular">
                            {time.timeLabel}
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
                {preview.openDays > preview.days.length ? <p className="text-sm text-muted">And more on later days.</p> : null}
              </>
            )}
          </div>
        ) : (
          <div className="space-y-3" aria-hidden="true">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-6 w-56" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        )}
        <p className="flex items-start gap-2 border-t border-line pt-3 text-xs leading-relaxed text-muted">
          <CalendarClock className="mt-px size-4 shrink-0" aria-hidden="true" />
          Customers see arrival windows like these on their estimate and pick one. Times already booked are left out.
        </p>
      </CardBody>
    </Card>
  );
}
