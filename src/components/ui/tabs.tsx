"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface TabLink {
  href: string;
  label: ReactNode;
  /** Small count shown after the label. */
  count?: number;
  /** Match only this exact path (for a section's index page). */
  exact?: boolean;
}

const strip = "-mx-4 flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden";
const pill = "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold transition-colors";
const on = "bg-ink text-white";
const off = "text-ink-2 hover:bg-sunken";

function Count({ value, active }: { value: number; active: boolean }) {
  return <span className={cn("tabular rounded-full px-1.5 text-xs", active ? "bg-white/20" : "bg-sunken text-muted")}>{value}</span>;
}

/** Navigation between the pages of one section. Scrolls sideways on phones instead of wrapping. */
export function LinkTabs({ tabs, className, label }: { tabs: readonly TabLink[]; className?: string; label: string }) {
  const pathname = usePathname();
  return (
    <nav aria-label={label} className={cn(strip, className)}>
      {tabs.map((tab) => {
        const path = tab.href.split("?")[0];
        const active = tab.exact ? pathname === path : pathname === path || pathname.startsWith(`${path}/`);
        return (
          <Link key={tab.href} href={tab.href} aria-current={active ? "page" : undefined} className={cn(pill, active ? on : off)}>
            {tab.label}
            {tab.count !== undefined ? <Count value={tab.count} active={active} /> : null}
          </Link>
        );
      })}
    </nav>
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  count?: number;
}

/** A small set of mutually exclusive choices held in component state (filters, view switches). */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
}: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className={cn(strip, className)}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button key={option.value} type="button" role="tab" aria-selected={active} onClick={() => onChange(option.value)} className={cn(pill, active ? on : off)}>
            {option.label}
            {option.count !== undefined ? <Count value={option.count} active={active} /> : null}
          </button>
        );
      })}
    </div>
  );
}
