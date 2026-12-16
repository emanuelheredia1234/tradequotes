"use client";

import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface ChoiceOption {
  value: string;
  label: ReactNode;
  hint?: ReactNode;
}

interface ChoiceGroupProps {
  /** Used for the input names and ids. */
  name: string;
  legend: ReactNode;
  options: readonly ChoiceOption[];
  value: string | null;
  onChange: (value: string) => void;
  error?: string | null;
  optional?: boolean;
  /** Lay the options out side by side (short labels such as Yes / No). */
  columns?: 1 | 2;
  className?: string;
}

/**
 * One-of-many question shown as large tappable cards. Native radio inputs
 * underneath, so arrow keys, screen readers and in-app browser autofill all
 * behave as they would on a plain form.
 */
export function ChoiceGroup({ name, legend, options, value, onChange, error, optional, columns = 1, className }: ChoiceGroupProps) {
  const errorId = `${name}-error`;
  return (
    <fieldset className={cn("min-w-0", className)} aria-describedby={error ? errorId : undefined} aria-invalid={error ? true : undefined}>
      <legend className="mb-2.5 flex w-full items-baseline justify-between gap-3 text-[15px] font-semibold leading-snug text-ink">
        <span>{legend}</span>
        {optional ? <span className="text-xs font-medium text-faint">Optional</span> : null}
      </legend>
      <div className={cn("grid gap-2.5", columns === 2 && "grid-cols-2")}>
        {options.map((option) => {
          const id = `${name}-${option.value}`;
          const checked = value === option.value;
          return (
            <label
              key={option.value}
              htmlFor={id}
              className={cn(
                "relative flex min-h-14 cursor-pointer items-center gap-3 rounded-(--radius-control) border bg-surface px-4 py-3 text-[15px] leading-snug transition-[border-color,background-color,box-shadow] duration-150",
                "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-(--brand)",
                checked ? "border-(--brand-ink) bg-(--brand-soft) shadow-[inset_0_0_0_1px_var(--brand-ink)]" : "border-line-strong hover:border-ink/40",
                error && !checked && "border-danger/60",
              )}
            >
              <input id={id} type="radio" name={name} value={option.value} checked={checked} onChange={() => onChange(option.value)} className="sr-only" />
              <span
                aria-hidden="true"
                className={cn("flex size-5 shrink-0 items-center justify-center rounded-full border-2", checked ? "border-(--brand-ink) bg-(--brand-ink) text-white" : "border-line-strong bg-surface")}
              >
                {checked ? <Check className="size-3" strokeWidth={3.5} /> : null}
              </span>
              <span className="min-w-0">
                <span className={cn("block font-medium text-ink", checked && "font-semibold")}>{option.label}</span>
                {option.hint ? <span className="mt-0.5 block text-sm text-muted">{option.hint}</span> : null}
              </span>
            </label>
          );
        })}
      </div>
      {error ? (
        <p id={errorId} role="alert" className="mt-2 text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
