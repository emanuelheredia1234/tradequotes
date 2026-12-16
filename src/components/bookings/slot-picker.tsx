"use client";

import { Clock, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { SlotDto, SlotsResponse } from "@/lib/api";
import { api, errorText } from "@/lib/client/api";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/progress";

type SlotsState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: SlotsResponse };

/** Open windows from the server. `exclude` frees the window of the appointment being moved. */
export function useOpenSlots(enabled: boolean, exclude?: string) {
  const [state, setState] = useState<SlotsState>({ status: "loading" });

  /** Resolves to the fresh windows, or null when they could not be loaded. */
  const load = useCallback(async (): Promise<SlotsResponse | null> => {
    setState({ status: "loading" });
    try {
      const data = await api<SlotsResponse>(`/api/app/bookings/slots${exclude ? `?exclude=${encodeURIComponent(exclude)}` : ""}`);
      setState({ status: "ready", data });
      return data;
    } catch (err) {
      setState({ status: "error", message: errorText(err) });
      return null;
    }
  }, [exclude]);

  useEffect(() => {
    // Loading here keeps a dialog's windows fresh each time it opens; a background refresh would move times under the contractor's finger.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (enabled) void load();
  }, [enabled, load]);

  return { state, reload: load };
}

/** Whether a window is still among the open ones, so a choice survives a failed save unless the window itself went. */
export function stillOpen(data: SlotsResponse | null, start: string): boolean {
  return data !== null && data.days.some((day) => day.slots.some((slot) => slot.start === start));
}

/** Pick a day, then an arrival window on it. */
export function SlotPicker({ state, reload, value, onChange, emptyText }: { state: SlotsState; reload: () => unknown; value: string | null; onChange: (slot: SlotDto) => void; emptyText: string }) {
  const days = state.status === "ready" ? state.data.days.filter((d) => d.slots.length) : [];
  const [day, setDay] = useState<string | null>(null);
  const current = days.find((d) => d.day === day) ?? days.find((d) => d.slots.some((s) => s.start === value)) ?? days[0];

  if (state.status === "loading") {
    return (
      <div aria-busy="true" aria-label="Loading open times" className="space-y-3">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] gap-2">
          {Array.from({ length: 7 }, (_, i) => (
            <Skeleton key={i} className="h-16" />
          ))}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <Notice tone="danger" title="Open times did not load">
        <p>{state.message}</p>
        <Button variant="secondary" size="sm" className="mt-2" onClick={() => void reload()} icon={<RefreshCw className="size-4" aria-hidden="true" />}>
          Try again
        </Button>
      </Notice>
    );
  }
  if (!current) return <p className="rounded-(--radius-control) bg-sunken px-4 py-3 text-[15px] text-ink-2">{emptyText}</p>;

  return (
    <div>
      {/* Days wrap onto rows rather than scroll sideways, so later days are never hidden off-screen. */}
      <div role="group" aria-label="Day" className="grid grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] gap-2">
        {days.map((d) => {
          const [weekday, ...rest] = d.dayLabel.split(", ");
          const active = d.day === current.day;
          return (
            <button
              key={d.day}
              type="button"
              onClick={() => setDay(d.day)}
              aria-pressed={active}
              aria-label={d.dayLabel}
              className={cn(
                "flex h-16 min-w-0 flex-col items-center justify-center rounded-(--radius-control) border px-1 text-center transition-colors",
                active ? "border-ink bg-ink text-white" : "border-line-strong bg-surface text-ink hover:border-ink/40",
              )}
            >
              <span className="text-xs font-semibold uppercase tracking-wide opacity-80">{weekday}</span>
              <span className="text-[15px] font-bold whitespace-nowrap">{rest.join(", ") || weekday}</span>
            </button>
          );
        })}
      </div>
      <p className="mt-4 mb-2 text-sm font-semibold text-ink">{current.dayLabel}</p>
      <div role="group" aria-label={`Arrival windows on ${current.dayLabel}`} className="grid gap-2 sm:grid-cols-2">
        {current.slots.map((slot) => {
          const selected = slot.start === value;
          return (
            <button
              key={slot.start}
              type="button"
              onClick={() => onChange(slot)}
              aria-pressed={selected}
              className={cn(
                "flex min-h-12 w-full items-center gap-2.5 rounded-(--radius-control) border bg-surface px-3.5 text-left text-[15px] font-semibold transition-[border-color,background-color] hover:border-ink/40",
                selected ? "border-(--brand) bg-brand-soft text-ink shadow-[inset_0_0_0_1px_var(--brand)]" : "border-line-strong text-ink",
              )}
            >
              <Clock className="size-4 shrink-0 text-muted" aria-hidden="true" />
              {slot.timeLabel}
            </button>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-muted">{state.data.timezoneLabel}. Each time is the window you arrive in.</p>
    </div>
  );
}
