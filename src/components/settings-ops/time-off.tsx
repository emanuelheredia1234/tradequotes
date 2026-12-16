"use client";

import { CalendarOff, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { MAX_TIME_OFF } from "@/lib/dto/operations";
import type { BookingSettings } from "@/lib/types";

type TimeOffEntry = BookingSettings["timeOff"][number];

interface Props {
  entries: TimeOffEntry[];
  onChange(entries: TimeOffEntry[]): void;
  /** Business-local date of today, yyyy-mm-dd, as the starting point for a new entry. */
  today: string;
  error(path: string): string | null;
}

/** Days off (holidays, trade shows, a week away) when no visit can be booked. */
export function TimeOff({ entries, onChange, today, error }: Props) {
  const set = (i: number, patch: Partial<TimeOffEntry>) => onChange(entries.map((e, k) => (k === i ? { ...e, ...patch } : e)));

  return (
    <div className="space-y-4">
      {entries.length === 0 ? (
        <div className="flex items-center gap-3 rounded-(--radius-control) bg-paper px-4 py-3.5 text-sm text-muted">
          <CalendarOff className="size-5 shrink-0" aria-hidden="true" />
          No days off planned. Add holidays or time away so nobody books a visit while you are out.
        </div>
      ) : (
        <ul className="space-y-3">
          {entries.map((entry, i) => (
            <li key={i} className="rounded-(--radius-control) border border-line bg-paper p-3.5">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-[1fr_1fr_1.4fr_auto] sm:items-end">
                <Field label="First day" htmlFor={`off-${i}-from`} error={error(`${i}.from`)}>
                  <Input
                    id={`off-${i}-from`}
                    type="date"
                    value={entry.from}
                    invalid={Boolean(error(`${i}.from`))}
                    className="px-3"
                    onChange={(event) => set(i, { from: event.target.value, to: entry.to < event.target.value ? event.target.value : entry.to })}
                  />
                </Field>
                <Field label="Last day" htmlFor={`off-${i}-to`} error={error(`${i}.to`)}>
                  <Input id={`off-${i}-to`} type="date" min={entry.from} value={entry.to} invalid={Boolean(error(`${i}.to`))} className="px-3" onChange={(event) => set(i, { to: event.target.value })} />
                </Field>
                <Field label="Note for yourself" htmlFor={`off-${i}-label`} optional className="col-span-2 sm:col-span-1" error={error(`${i}.label`)}>
                  <Input id={`off-${i}-label`} type="text" maxLength={60} value={entry.label ?? ""} onChange={(event) => set(i, { label: event.target.value })} />
                </Field>
                <Button
                  variant="ghost"
                  className="col-span-2 h-12 justify-self-start text-muted hover:text-danger sm:col-span-1"
                  onClick={() => onChange(entries.filter((_, k) => k !== i))}
                  icon={<Trash2 className="size-[18px]" aria-hidden="true" />}
                  aria-label={`Remove time off from ${entry.from} to ${entry.to}`}
                >
                  <span className="sm:hidden">Remove</span>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Button variant="secondary" disabled={entries.length >= MAX_TIME_OFF} onClick={() => onChange([...entries, { from: today, to: today }])} icon={<Plus className="size-4" aria-hidden="true" />}>
        Add time off
      </Button>
    </div>
  );
}
