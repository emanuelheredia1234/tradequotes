import { cn } from "@/lib/cn";

/** Determinate progress for background work (website scan, ad rendering, uploads). */
export function ProgressBar({ value, label, className }: { value: number; label: string; className?: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className={cn("h-2 overflow-hidden rounded-full bg-sunken", className)}>
      <div className="h-full rounded-full bg-(--brand) transition-[width] duration-500 ease-out" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Placeholder block shown while content loads; sized by the caller. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("animate-pulse rounded-lg bg-sunken", className)} />;
}
