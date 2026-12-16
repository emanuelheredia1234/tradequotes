"use client";

import { AlertCircle, Check, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { LeaveGuard } from "./leave-guard";

interface Props {
  dirty: boolean;
  pending: boolean;
  /** Message from the last failed save. */
  error: string | null;
  onReset?: () => void;
  className?: string;
}

/**
 * The one Save button of a settings page, kept in view at the bottom of the
 * screen (above the tab bar on phones). It is the form's submit button, so
 * Enter in a text field saves too. Also guards against leaving with unsaved
 * changes.
 */
export function SaveBar({ dirty, pending, error, onReset, className }: Props) {
  return (
    <div className={cn("sticky bottom-[calc(4rem+max(0.75rem,env(safe-area-inset-bottom)))] z-20 mt-6 lg:bottom-4", className)}>
      <div
        className={cn(
          "flex items-center justify-between gap-3 rounded-(--radius-card) border bg-surface/95 py-2.5 pl-4 pr-2.5 shadow-pop backdrop-blur",
          error ? "border-danger/40" : "border-line",
        )}
      >
        <p aria-live="polite" className={cn("flex min-w-0 items-center gap-2 text-sm font-medium", error ? "text-danger" : dirty ? "text-ink" : "text-muted")}>
          {error ? (
            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          ) : dirty ? (
            <span className="size-2 shrink-0 rounded-full bg-(--brand)" aria-hidden="true" />
          ) : (
            <Check className="size-4 shrink-0 text-ok" aria-hidden="true" />
          )}
          <span className="line-clamp-2">{error ?? (pending ? "Saving…" : dirty ? "Unsaved changes" : "All changes saved")}</span>
        </p>
        <div className="flex shrink-0 items-center gap-1.5">
          {dirty && onReset ? (
            <Button variant="ghost" onClick={onReset} disabled={pending} className="w-11 px-0 sm:w-auto sm:px-4" aria-label="Undo changes" icon={<RotateCcw className="size-[18px] sm:hidden" aria-hidden="true" />}>
              <span className="hidden sm:inline">Undo changes</span>
            </Button>
          ) : null}
          <Button type="submit" disabled={!dirty} loading={pending} className="min-w-24">
            Save
          </Button>
        </div>
      </div>
      <LeaveGuard dirty={dirty && !pending} />
    </div>
  );
}
