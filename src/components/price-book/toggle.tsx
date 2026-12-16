"use client";

import type { InputHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

/**
 * The on/off switch of the Switch primitive without its visible label, for
 * rows where the row itself says what is switched (the label goes to screen
 * readers through `aria-label`). The whole 44 px box is the touch target.
 */
export function Toggle({ className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { "aria-label": string }) {
  return (
    <label className={cn("inline-flex h-11 w-14 shrink-0 cursor-pointer items-center justify-center", rest.disabled && "cursor-default opacity-60", className)}>
      <span className="relative inline-flex">
        <input type="checkbox" role="switch" className="peer sr-only" {...rest} />
        <span className="h-7 w-12 rounded-full bg-line-strong transition-colors peer-checked:bg-(--brand) peer-focus-visible:ring-4 peer-focus-visible:ring-(--brand)/25" />
        <span className="pointer-events-none absolute left-1 top-1 size-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-5" />
      </span>
    </label>
  );
}
