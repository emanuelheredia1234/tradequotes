import { Check, ChevronDown } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { ProgressBar } from "@/components/ui/progress";
import { cn } from "@/lib/cn";
import { SETUP_STEPS, setupStepPath, type SetupProgress, type SetupStepId } from "./types";

interface FrameProps {
  /** The step on screen; "done" for the finish screen. */
  current: SetupStepId | "done";
  progress: SetupProgress;
  children: ReactNode;
}

function StepList({ current, progress }: { current: FrameProps["current"]; progress: SetupProgress }) {
  return (
    <ol className="space-y-0.5">
      {progress.steps.map((step, index) => {
        const active = step.id === current;
        return (
          <li key={step.id}>
            <Link
              href={setupStepPath(step.id)}
              aria-current={active ? "step" : undefined}
              className={cn(
                "flex min-h-11 items-center gap-3 rounded-(--radius-control) px-2.5 py-2 text-sm transition-colors",
                active ? "bg-surface font-bold text-ink shadow-card ring-1 ring-line" : "text-ink-2 hover:bg-sunken",
              )}
            >
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                  step.done ? "bg-ok text-white" : active ? "bg-ink text-white" : "border border-line-strong bg-surface text-muted",
                )}
                aria-hidden="true"
              >
                {step.done ? <Check className="size-3.5" strokeWidth={3} /> : index + 1}
              </span>
              <span className="min-w-0 flex-1 leading-snug">
                {step.title}
                {step.optional ? <span className="ml-1.5 text-xs font-medium text-faint">Optional</span> : null}
              </span>
              <span className="sr-only">{step.done ? "(done)" : "(not done yet)"}</span>
            </Link>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The frame around every setup screen: the list of steps with what is done
 * (a sidebar on wide screens, a collapsible list on phones) and a way out.
 * Every step can be opened at any time; nothing is lost by leaving.
 */
export function SetupFrame({ current, progress, children }: FrameProps) {
  const index = SETUP_STEPS.findIndex((step) => step.id === current);
  const pct = progress.totalCount ? (progress.doneCount / progress.totalCount) * 100 : 0;
  const counter = `${progress.doneCount} of ${progress.totalCount} done`;

  return (
    <div className="mx-auto max-w-5xl lg:grid lg:grid-cols-[232px_minmax(0,1fr)] lg:items-start lg:gap-10">
      <aside className="sticky top-9 hidden lg:block" aria-label="Setup steps">
        <p className="px-2.5 text-xs font-semibold uppercase tracking-wider text-faint">Set up your business</p>
        <div className="mt-2 px-2.5">
          <ProgressBar value={pct} label="Setup progress" />
          <p className="mt-1.5 text-xs font-medium text-muted">{counter}</p>
        </div>
        <nav className="mt-4" aria-label="Setup steps">
          <StepList current={current} progress={progress} />
        </nav>
        <Link href="/app" className="mt-4 inline-flex min-h-11 items-center px-2.5 text-sm font-semibold text-muted underline decoration-line-strong underline-offset-4 hover:text-ink">
          Finish later
        </Link>
      </aside>

      <div className="min-w-0">
        <details className="group mb-5 rounded-(--radius-card) border border-line bg-surface shadow-card lg:hidden">
          <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold uppercase tracking-wider text-faint">{index >= 0 ? `Step ${index + 1} of ${SETUP_STEPS.length}` : "Setup"}</span>
              <span className="mt-1 block">
                <ProgressBar value={pct} label="Setup progress" />
              </span>
            </span>
            {/* "Step 1 of 7" beside "0 of 6 done" read as two conflicting counts; the bar carries progress here. */}
            <span className="shrink-0 text-xs font-semibold text-ink-2">All steps</span>
            <ChevronDown className="size-5 shrink-0 text-muted transition-transform group-open:rotate-180" aria-hidden="true" />
            <span className="sr-only">({counter})</span>
          </summary>
          <nav className="border-t border-line p-2" aria-label="Setup steps">
            <StepList current={current} progress={progress} />
            <Link href="/app" className="mt-1 flex min-h-11 items-center px-2.5 text-sm font-semibold text-muted underline decoration-line-strong underline-offset-4">
              Finish later
            </Link>
          </nav>
        </details>
        {children}
      </div>
    </div>
  );
}

/** Title block of one step. */
export function StepHeader({ step, title, description }: { step: SetupStepId; title: ReactNode; description?: ReactNode }) {
  const index = SETUP_STEPS.findIndex((s) => s.id === step);
  const info = SETUP_STEPS[index];
  return (
    <header className="mb-6">
      <p className="hidden text-xs font-semibold uppercase tracking-wider text-faint lg:block">
        Step {index + 1} of {SETUP_STEPS.length}
        {info?.optional ? " · Optional" : null}
      </p>
      <h1 className="mt-1 text-[26px] font-extrabold leading-tight tracking-tight text-ink sm:text-3xl">{title}</h1>
      {description ? <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-muted">{description}</p> : null}
    </header>
  );
}

/**
 * Back, skip and continue. On phones the main action comes first and fills
 * the width; on wide screens it sits on the right.
 */
export function StepFooter({ back, skip, children }: { back?: string | null; skip?: string | null; children?: ReactNode }) {
  return (
    <div className="mt-8 flex flex-col-reverse gap-3 border-t border-line pt-5 sm:flex-row sm:items-center sm:justify-between">
      {back ? (
        <Link href={back} className="inline-flex min-h-11 items-center justify-center rounded-(--radius-control) px-3 text-[15px] font-semibold text-ink-2 hover:bg-sunken sm:justify-start">
          Back
        </Link>
      ) : (
        <span className="hidden sm:block" />
      )}
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center">
        {skip ? (
          <Link href={skip} className="inline-flex min-h-11 items-center justify-center rounded-(--radius-control) px-4 text-[15px] font-semibold text-ink-2 hover:bg-sunken">
            Skip for now
          </Link>
        ) : null}
        {children}
      </div>
    </div>
  );
}
