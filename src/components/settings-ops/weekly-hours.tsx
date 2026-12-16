"use client";

import { Copy, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { WEEKDAYS, WEEKDAY_LABELS } from "@/lib/defaults";
import { MAX_RANGES_PER_DAY, formatClockText } from "@/lib/dto/operations";
import type { TimeWindow, Weekday } from "@/lib/types";
import { cn } from "@/lib/cn";

interface Props {
  hours: Record<Weekday, TimeWindow[]>;
  onChange(hours: Record<Weekday, TimeWindow[]>): void;
  /** Server message for "day.index.start" / "day.index.end" / "day". */
  error(path: string): string | null;
}

const WORKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri"];

const toMinutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const toClock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** A sensible next range: an hour after the last one ends, four hours long, inside the day. */
function nextRange(ranges: TimeWindow[]): TimeWindow {
  if (!ranges.length) return { start: "08:00", end: "17:00" };
  // An end of "00:00" is the midnight that closes the day.
  const lastEnd = toMinutes(ranges[ranges.length - 1].end) || 24 * 60;
  const start = Math.min(lastEnd + 60, 22 * 60);
  return { start: toClock(start), end: toClock(Math.min(start + 240, 23 * 60 + 45)) };
}

function summary(ranges: TimeWindow[]): string {
  return ranges.map((r) => `${formatClockText(r.start)} to ${formatClockText(r.end)}`).join(", ");
}

/** Opening hours for each weekday: closed, or one or more time ranges. */
export function WeeklyHours({ hours, onChange, error }: Props) {
  const setDay = (day: Weekday, ranges: TimeWindow[]) => onChange({ ...hours, [day]: ranges });
  // One copy button, on the first open weekday, is enough: that is the day contractors set up first.
  const firstOpenWorkday = WORKDAYS.find((d) => hours[d].length > 0);

  return (
    <ul className="divide-y divide-line">
      {WEEKDAYS.map((day) => {
        const ranges = hours[day];
        const open = ranges.length > 0;
        const label = WEEKDAY_LABELS[day];
        return (
          <li key={day} className="py-4 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-start gap-x-4 gap-y-3 sm:flex-nowrap">
              <div className="flex w-full items-center justify-between gap-3 sm:w-40 sm:shrink-0 sm:pt-2.5">
                <label htmlFor={`open-${day}`} className="flex cursor-pointer items-center gap-3">
                  <span className="relative inline-flex shrink-0">
                    <input
                      id={`open-${day}`}
                      type="checkbox"
                      role="switch"
                      className="peer sr-only"
                      checked={open}
                      onChange={(event) => setDay(day, event.target.checked ? [nextRange([])] : [])}
                    />
                    <span className="h-7 w-12 rounded-full bg-line-strong transition-colors peer-checked:bg-(--brand) peer-focus-visible:ring-4 peer-focus-visible:ring-(--brand)/25" />
                    <span className="pointer-events-none absolute left-1 top-1 size-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-5" />
                  </span>
                  <span className="font-semibold text-ink">{label}</span>
                </label>
                {!open ? <span className="text-sm text-muted sm:hidden">Closed</span> : null}
              </div>

              {open ? (
                <div className="min-w-0 flex-1 space-y-2.5">
                  {ranges.map((range, i) => {
                    const startError = error(`${day}.${i}.start`);
                    const endError = error(`${day}.${i}.end`);
                    return (
                      <div key={i}>
                        <div className="flex items-center gap-2">
                          <Input
                            id={`${day}-${i}-start`}
                            type="time"
                            step={900}
                            aria-label={`${label}, range ${i + 1}, from`}
                            value={range.start}
                            invalid={Boolean(startError)}
                            className="min-w-0 flex-1 px-3 sm:max-w-36 max-sm:[&::-webkit-calendar-picker-indicator]:hidden"
                            onChange={(event) => setDay(day, ranges.map((r, k) => (k === i ? { ...r, start: event.target.value } : r)))}
                          />
                          <span className="shrink-0 text-sm text-muted" aria-hidden="true">
                            to
                          </span>
                          <Input
                            id={`${day}-${i}-end`}
                            type="time"
                            step={900}
                            aria-label={`${label}, range ${i + 1}, until`}
                            value={range.end}
                            invalid={Boolean(endError)}
                            className="min-w-0 flex-1 px-3 sm:max-w-36 max-sm:[&::-webkit-calendar-picker-indicator]:hidden"
                            onChange={(event) => setDay(day, ranges.map((r, k) => (k === i ? { ...r, end: event.target.value } : r)))}
                          />
                          <button
                            type="button"
                            onClick={() => setDay(day, ranges.filter((_, k) => k !== i))}
                            className="inline-flex size-11 shrink-0 items-center justify-center rounded-(--radius-control) text-muted hover:bg-sunken hover:text-danger"
                            aria-label={`Remove ${label} ${formatClockText(range.start)} to ${formatClockText(range.end)}`}
                          >
                            <Trash2 className="size-[18px]" aria-hidden="true" />
                          </button>
                        </div>
                        {startError || endError ? (
                          <p role="alert" className="mt-1 text-sm font-medium text-danger">
                            {startError ?? endError}
                          </p>
                        ) : range.end === "00:00" ? (
                          // A time box shows midnight as 12:00 AM, which reads like the start of the day.
                          <p className="mt-1 text-sm text-muted">Until midnight, at the end of the day.</p>
                        ) : null}
                      </div>
                    );
                  })}
                  {error(day) ? (
                    <p role="alert" className="text-sm font-medium text-danger">
                      {error(day)}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-x-1 gap-y-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="-ml-2 h-10"
                      disabled={ranges.length >= MAX_RANGES_PER_DAY}
                      onClick={() => setDay(day, [...ranges, nextRange(ranges)])}
                      icon={<Plus className="size-4" aria-hidden="true" />}
                    >
                      Add hours
                    </Button>
                    {day === firstOpenWorkday ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-10"
                        aria-label={`Copy ${label}'s hours (${summary(ranges)}) to every weekday`}
                        onClick={() => onChange({ ...hours, ...Object.fromEntries(WORKDAYS.map((d) => [d, ranges.map((r) => ({ ...r }))])) })}
                        icon={<Copy className="size-4" aria-hidden="true" />}
                      >
                        Copy to all weekdays
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <p className={cn("hidden pt-2.5 text-sm text-muted sm:block")}>Closed. Customers cannot book this day.</p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
