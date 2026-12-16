"use client";

import { Plus, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";

interface Props {
  /** Id of the text box, for the Field label. */
  id: string;
  values: string[];
  onChange(values: string[]): void;
  max: number;
  maxLength: number;
  placeholder?: string;
  /** Words for one item in button labels, e.g. "area". */
  noun: string;
  invalid?: boolean;
  /** Server messages per item index. */
  itemError?: (index: number) => string | null;
}

/**
 * Short items typed one at a time (towns, ZIP codes). Enter or a comma adds
 * the item; each chip has its own remove button.
 */
export function ChipInput({ id, values, onChange, max, maxLength, placeholder, noun, invalid, itemError }: Props) {
  const [draft, setDraft] = useState("");
  const full = values.length >= max;

  function add(raw: string) {
    const parts = raw
      .split(",")
      .map((p) => p.replace(/\s+/g, " ").trim().slice(0, maxLength))
      .filter(Boolean);
    if (!parts.length) return;
    const next = [...values];
    for (const part of parts) {
      if (next.length >= max) break;
      if (!next.some((v) => v.toLowerCase() === part.toLowerCase())) next.push(part);
    }
    onChange(next);
    setDraft("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      add(draft);
    } else if (event.key === "Backspace" && !draft && values.length) {
      onChange(values.slice(0, -1));
    }
  }

  return (
    <div className="space-y-2.5">
      {values.length ? (
        <ul className="flex flex-wrap gap-2" aria-label={`Your ${noun}s`}>
          {values.map((value, index) => {
            const problem = itemError?.(index);
            return (
              <li
                key={value}
                className={cn(
                  "inline-flex h-11 max-w-full items-center rounded-full border pl-4 text-sm font-medium",
                  problem ? "border-danger bg-danger-soft text-danger" : "border-line-strong bg-sunken text-ink",
                )}
                title={problem ?? undefined}
              >
                <span className="truncate">{value}</span>
                {problem ? <span className="sr-only">{`: ${problem}`}</span> : null}
                <button
                  type="button"
                  onClick={() => onChange(values.filter((_, i) => i !== index))}
                  className="-my-px -mr-px inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-line hover:text-ink focus-visible:outline-2 focus-visible:outline-(--brand)"
                  aria-label={`Remove ${value}`}
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="flex gap-2">
        <Input
          id={id}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => add(draft)}
          placeholder={full ? `You can list up to ${max} ${noun}s` : placeholder}
          maxLength={maxLength * 4}
          disabled={full}
          invalid={invalid}
          enterKeyHint="done"
        />
        <Button variant="secondary" onClick={() => add(draft)} disabled={full || !draft.trim()} className="h-12 shrink-0" icon={<Plus className="size-4" aria-hidden="true" />}>
          Add
        </Button>
      </div>
    </div>
  );
}
