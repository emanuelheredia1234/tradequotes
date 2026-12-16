"use client";

import { Check, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { setupStepPath, type SetupProgress } from "@/components/onboarding/types";
import { Button, LinkButton } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ProgressBar } from "@/components/ui/progress";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import { cn } from "@/lib/cn";

/** Compact setup checklist shown on the overview until setup is finished or hidden. */
export function SetupChecklist({ progress }: { progress: SetupProgress }) {
  const router = useRouter();
  const toast = useToast();
  const [hiding, setHiding] = useState(false);
  const pct = progress.totalCount ? (progress.doneCount / progress.totalCount) * 100 : 0;
  const next = progress.nextStep;

  async function hide() {
    setHiding(true);
    try {
      await api("/api/app/onboarding/dismiss", { body: { dismissed: true } });
      toast.info("Checklist hidden. The setup steps stay linked at the bottom of this page.");
      router.refresh();
    } catch (err) {
      toast.error(errorText(err));
      setHiding(false);
    }
  }

  return (
    <Card className="overflow-hidden">
      <div className="flex items-start justify-between gap-3 px-5 pt-5">
        <div className="min-w-0">
          <h2 className="text-base font-bold tracking-tight text-ink">Finish setting up</h2>
          <p className="mt-0.5 text-sm text-muted">
            {progress.doneCount} of {progress.totalCount} done. Each step makes your ads and estimates better.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={hide} loading={hiding} className="-mr-2 -mt-2 h-11 shrink-0">
          Hide
        </Button>
      </div>
      <div className="px-5 pt-3">
        <ProgressBar value={pct} label="Setup progress" />
      </div>
      <ol className="mt-3 grid border-t border-line sm:grid-cols-2">
        {progress.steps.map((step) => (
          <li key={step.id} className="border-b border-line sm:odd:border-r">
            <Link href={setupStepPath(step.id)} className="flex min-h-14 items-center gap-3 px-5 py-2.5 transition-colors hover:bg-sunken">
              <span
                className={cn("flex size-6 shrink-0 items-center justify-center rounded-full", step.done ? "bg-ok text-white" : "border-2 border-line-strong")}
                aria-hidden="true"
              >
                {step.done ? <Check className="size-3.5" strokeWidth={3} /> : null}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn("block text-sm font-semibold", step.done ? "text-muted" : "text-ink")}>
                  {step.title}
                  {step.optional ? <span className="ml-1.5 text-xs font-medium text-faint">Optional</span> : null}
                  <span className="sr-only">{step.done ? " (done)" : " (to do)"}</span>
                </span>
                <span className="block truncate text-xs text-muted">{step.summary}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-faint" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ol>
      {next ? (
        <div className="p-4 sm:px-5">
          <LinkButton href={setupStepPath(next)} className="w-full sm:w-auto">
            Continue setup
          </LinkButton>
        </div>
      ) : null}
    </Card>
  );
}
