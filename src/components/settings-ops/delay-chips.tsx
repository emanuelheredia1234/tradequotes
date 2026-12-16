"use client";

import { Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

interface Props {
  /** Hours, in display order. */
  values: number[];
  onChange(values: number[]): void;
  /** Values offered in the add list. */
  choices: readonly number[];
  max: number;
  /** "3 hours", "1 day" */
  format(hours: number): string;
  /** How a chip reads to a screen reader: "Follow-up after 3 hours". */
  describe(hours: number): string;
  /** Order kept on screen: soonest first or furthest first. */
  order: "ascending" | "descending";
  addLabel: string;
  disabled?: boolean;
  invalid?: boolean;
}

/**
 * A short list of delays shown as removable chips, with a picker for adding
 * one more. The list stays sorted, so it always reads in the order things happen.
 */
export function DelayChips({ values, onChange, choices, max, format, describe, order, addLabel, disabled, invalid }: Props) {
  const [adding, setAdding] = useState(false);
  const pickerId = useId();
  const left = choices.filter((c) => !values.includes(c));
  const full = values.length >= max;
  const sort = (list: number[]) => [...list].sort((a, b) => (order === "ascending" ? a - b : b - a));

  return (
    <div className="space-y-3">
      <ul className="flex flex-wrap gap-2" aria-label={addLabel}>
        {values.map((hours) => (
          <li
            key={hours}
            className={cn(
              "inline-flex h-10 items-center gap-1 rounded-full border pl-4 pr-1 text-sm font-semibold tabular",
              invalid ? "border-danger bg-danger-soft text-danger" : "border-line-strong bg-surface text-ink",
              disabled && "opacity-60",
            )}
          >
            {format(hours)}
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(values.filter((v) => v !== hours))}
              className="inline-flex size-8 items-center justify-center rounded-full text-muted hover:bg-sunken hover:text-ink disabled:pointer-events-none"
              aria-label={`Remove ${describe(hours).toLowerCase()}`}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </li>
        ))}
        {!full && !adding ? (
          <li>
            <Button variant="secondary" size="sm" className="h-10 rounded-full" disabled={disabled || !left.length} onClick={() => setAdding(true)} icon={<Plus className="size-4" aria-hidden="true" />}>
              Add
            </Button>
          </li>
        ) : null}
      </ul>

      {adding && !full ? (
        <div role="group" aria-labelledby={pickerId} className="rounded-(--radius-control) border border-line bg-paper p-3">
          <p id={pickerId} className="mb-2 text-sm font-semibold text-ink">
            {addLabel}
          </p>
          <div className="flex flex-wrap gap-2">
            {left.map((hours) => (
              <button
                key={hours}
                type="button"
                onClick={() => {
                  onChange(sort([...values, hours]));
                  setAdding(false);
                }}
                className="h-10 rounded-full border border-line-strong bg-surface px-4 text-sm font-semibold text-ink tabular hover:border-ink/40 hover:bg-sunken"
              >
                {format(hours)}
              </button>
            ))}
            <Button variant="ghost" size="sm" className="h-10" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
