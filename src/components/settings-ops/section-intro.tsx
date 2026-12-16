import type { ReactNode } from "react";

/** Title and one-line purpose of a settings page, below the shared settings header and tabs. */
export function SectionIntro({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 max-w-2xl">
        <h2 className="text-xl font-bold tracking-tight text-ink">{title}</h2>
        <p className="mt-1 text-[15px] leading-relaxed text-muted">{children}</p>
      </div>
      {action ? <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div> : null}
    </div>
  );
}
