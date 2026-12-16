"use client";

import { useState, type InputHTMLAttributes } from "react";
import { Input } from "@/components/ui/field";
import { dollarsInput, parseDollars } from "@/lib/dto/price-book";
import { cn } from "@/lib/cn";

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> {
  id: string;
  /** Current amount in cents; null while the box is empty or holds something that is not an amount. */
  cents: number | null;
  /** Called on every keystroke with the parsed amount (null when it cannot be read) and the raw text. */
  onCents(cents: number | null, text: string): void;
  invalid?: boolean;
}

/** "10000" → "10,000": prices are read at a glance, and parseDollars accepts the commas back. */
function display(cents: number | null): string {
  if (cents === null) return "";
  const [whole, fraction] = dollarsInput(cents).split(".");
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction ? `.${fraction}` : "");
}

/**
 * Dollars as a contractor types them ("4800", "$4,800", "12.50"), reported as
 * integer cents. The typed text is kept as is while it is being edited and
 * replaced only when the amount changes from outside (undo, a save).
 */
export function MoneyInput({ id, cents, onCents, invalid, className, onBlur, ...rest }: Props) {
  const [text, setText] = useState(display(cents));
  const [shown, setShown] = useState(cents);
  if (cents !== shown) {
    setShown(cents);
    if (parseDollars(text) !== cents) setText(display(cents));
  }

  return (
    <div className="relative">
      <span aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[15px] font-medium text-muted">
        $
      </span>
      <Input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={text}
        invalid={invalid}
        className={cn("tabular pl-7", className)}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          const parsed = next.trim() === "" ? null : parseDollars(next);
          setShown(parsed);
          onCents(parsed, next);
        }}
        onBlur={(event) => {
          // Tidy a readable amount once typing is done; leave unreadable text for the error to point at.
          const parsed = parseDollars(text);
          if (parsed !== null && display(parsed) !== text) setText(display(parsed));
          onBlur?.(event);
        }}
        {...rest}
      />
    </div>
  );
}
