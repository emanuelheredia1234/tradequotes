"use client";

import { CalendarDays, Clock } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { SlotDto, SlotsResponse } from "@/lib/api";
import { api, errorText } from "@/lib/client/api";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/progress";

/** A window as a large button: day on top, arrival time below. */
export function SlotButton({ slot, selected, onClick, showDay = true, current = false }: { slot: SlotDto; selected?: boolean; onClick: () => void; showDay?: boolean; current?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected ?? false}
      className={cn(
        "flex min-h-14 w-full items-center gap-3 rounded-(--radius-control) border bg-surface px-4 py-2.5 text-left transition-[border-color,background-color] duration-150 hover:border-ink/40",
        selected ? "border-(--brand-ink) bg-(--brand-soft) shadow-[inset_0_0_0_1px_var(--brand-ink)]" : "border-line-strong",
      )}
    >
      <Clock className="size-5 shrink-0 text-(--brand-ink)" aria-hidden="true" />
      <span className="min-w-0">
        {showDay ? <span className="block text-[15px] font-semibold text-ink">{slot.dayLabel}</span> : null}
        <span className={cn("block", showDay ? "text-sm text-muted" : "text-[15px] font-semibold text-ink")}>Arrives {slot.timeLabel}</span>
        {current ? <span className="block text-sm text-muted">Your current time</span> : null}
      </span>
    </button>
  );
}

/** Every open window for the next two weeks: pick a day, then a time. */
export function AllSlots({ data, selected, onPick, currentStart }: { data: SlotsResponse; selected: string | null; onPick: (slot: SlotDto) => void; currentStart?: string }) {
  const days = data.days.filter((d) => d.slots.length);
  const [day, setDay] = useState<string | null>(() => {
    const anchor = selected ?? currentStart;
    return days.find((d) => d.slots.some((s) => s.start === anchor))?.day ?? days[0]?.day ?? null;
  });
  const current = days.find((d) => d.day === day) ?? days[0];

  if (!current) {
    return <p className="rounded-(--radius-control) bg-sunken px-4 py-3 text-[15px] text-ink-2">There are no open times in the next two weeks.</p>;
  }

  return (
    <div>
      {/* Days wrap onto rows instead of scrolling sideways: a hidden scroll strip gives no hint that later days exist. */}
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
              className={cn(
                "flex h-16 min-w-0 flex-col items-center justify-center rounded-(--radius-control) border px-1 text-center transition-colors",
                active ? "border-(--brand) bg-(--brand) text-(--on-brand)" : "border-line-strong bg-surface text-ink hover:border-ink/40",
              )}
            >
              <span className="text-xs font-semibold uppercase tracking-wide opacity-80">{weekday}</span>
              <span className="text-[15px] font-bold whitespace-nowrap">{rest.join(", ") || weekday}</span>
            </button>
          );
        })}
      </div>
      <p className="mt-4 mb-2.5 text-sm font-semibold text-ink">{current.dayLabel}</p>
      <div className="grid gap-2.5 sm:grid-cols-2">
        {current.slots.map((slot) => (
          <SlotButton key={slot.start} slot={slot} showDay={false} selected={slot.start === selected} current={slot.start === currentStart} onClick={() => onPick(slot)} />
        ))}
      </div>
      <p className="mt-3 text-xs text-muted">Times are {data.timezoneLabel}. The window is when we arrive.</p>
    </div>
  );
}

/** Loads the full list of windows from `path` and keeps it fresh after a clash. */
export function useAllSlots(path: string) {
  const [data, setData] = useState<SlotsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api<SlotsResponse>(path));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [path]);

  return { data, error, loading, load };
}

/** Skeleton and error states around `AllSlots`, so the panel never jumps while it loads. */
export function AllSlotsLoader({
  state,
  selected,
  onPick,
  currentStart,
}: {
  state: ReturnType<typeof useAllSlots>;
  selected: string | null;
  onPick: (slot: SlotDto) => void;
  /** Start of the appointment being moved, marked so it is not mistaken for a new time. */
  currentStart?: string;
}) {
  const { data, error, loading, load } = state;
  useEffect(() => {
    if (!data && !loading && !error) void load();
  }, [data, loading, error, load]);

  if (error) {
    return (
      <Notice tone="danger" title="Could not load the times">
        <p>{error}</p>
        <Button variant="secondary" size="sm" className="mt-2" onClick={() => void load()}>
          Try again
        </Button>
      </Notice>
    );
  }
  if (!data) {
    return (
      <div aria-busy="true" aria-label="Loading times">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] gap-2">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
            <Skeleton key={i} className="h-16" />
          ))}
        </div>
        <div className="mt-11 grid gap-2.5 sm:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-14" />
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="relative">
      {loading ? (
        <p className="sr-only" aria-live="polite">
          Refreshing times
        </p>
      ) : null}
      <AllSlots data={data} selected={selected} onPick={onPick} currentStart={currentStart} />
    </div>
  );
}

export function NoTimes({ phone, businessName }: { phone: string | null; businessName: string }) {
  return (
    <div className="flex items-start gap-3 rounded-(--radius-control) bg-sunken px-4 py-3 text-[15px] text-ink-2">
      <CalendarDays className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
      <p>{phone ? `No times are open online right now. Call ${businessName} to set one up.` : `No times are open online right now. Reply to your estimate email to set one up.`}</p>
    </div>
  );
}
