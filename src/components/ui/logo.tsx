import { cn } from "@/lib/cn";

/** TradeQuotes mark: a speech bubble (the quote) holding a check. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-8", className)} aria-hidden="true">
      <rect width="32" height="32" rx="9" className="fill-brand" />
      <path d="M8 9.5A2.5 2.5 0 0 1 10.5 7h11A2.5 2.5 0 0 1 24 9.5v8a2.5 2.5 0 0 1-2.5 2.5H15l-4.4 4.2a.6.6 0 0 1-1-.43V20A2.5 2.5 0 0 1 8 17.5v-8Z" fill="#fff" />
      <path d="m12.2 13.6 2.6 2.6 5-5.2" fill="none" className="stroke-brand" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Logo({ className, tone = "dark" }: { className?: string; tone?: "dark" | "light" }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <LogoMark />
      <span className={cn("text-[19px] font-extrabold tracking-tight", tone === "dark" ? "text-ink" : "text-white")}>
        Trade<span className="text-brand">Quotes</span>
      </span>
    </span>
  );
}
