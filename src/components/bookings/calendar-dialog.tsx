"use client";

import { useState } from "react";
import { CalendarSync, RotateCcw } from "lucide-react";
import { Button, buttonClass } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useApiForm } from "@/components/ui/use-api-form";
import type { CalendarLinks } from "@/lib/dto/bookings";

const NO_FIELDS = [] as const;

const STEPS: readonly { app: string; how: string }[] = [
  { app: "Google Calendar", how: "On a computer, open Other calendars, choose + then From URL, and paste the address." },
  { app: "Apple Calendar", how: "Tap Subscribe on this device below, or choose File, New Calendar Subscription on a Mac and paste the address." },
  { app: "Outlook", how: "Choose Add calendar, then Subscribe from web, and paste the address." },
];

/**
 * The private calendar address, so booked appointments show up in the
 * calendar the contractor already lives in. Resetting it cuts off every
 * calendar using the old address.
 */
export function CalendarButton({ initial }: { initial: CalendarLinks }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [links, setLinks] = useState(initial);
  const [confirmReset, setConfirmReset] = useState(false);
  const reset = useApiForm<CalendarLinks>(NO_FIELDS);

  async function onReset() {
    const fresh = await reset.submit("/api/app/bookings/calendar-link", {});
    if (!fresh) return;
    setLinks(fresh);
    setConfirmReset(false);
    toast.success("New address ready. The old one no longer works.");
  }

  function close() {
    setOpen(false);
    setConfirmReset(false);
  }

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} icon={<CalendarSync className="size-4" aria-hidden="true" />}>
        {/* Two full-width labels do not fit side by side on a phone. */}
        <span className="hidden sm:inline">Add to my calendar</span>
        <span className="sm:hidden">My calendar</span>
      </Button>
      <Dialog open={open} onClose={close} title="See your appointments in your own calendar" description="Subscribe once and new bookings, moves and cancellations show up on their own.">
        <div className="space-y-5">
          <div className="space-y-2">
            <label htmlFor="calendar-address" className="text-sm font-semibold text-ink">
              Your calendar address
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="calendar-address"
                readOnly
                value={links.url}
                onFocus={(event) => event.currentTarget.select()}
                className="block h-11 w-full min-w-0 rounded-(--radius-control) border border-line-strong bg-sunken px-3.5 font-mono text-sm text-ink focus:border-(--brand) focus:outline-none focus:ring-4 focus:ring-(--brand)/15"
              />
              <CopyButton value={links.url} label="Copy address" size="md" className="shrink-0" />
            </div>
            <p className="text-sm text-muted">Keep it to yourself: anyone with this address can see your appointments.</p>
          </div>

          <ol className="space-y-3">
            {STEPS.map((step) => (
              <li key={step.app} className="text-[15px] leading-relaxed">
                <span className="font-semibold text-ink">{step.app}: </span>
                <span className="text-ink-2">{step.how}</span>
              </li>
            ))}
          </ol>

          <a href={links.webcalUrl} className={buttonClass({ variant: "secondary", full: true, className: "sm:w-auto" })}>
            <CalendarSync className="size-4" aria-hidden="true" />
            Subscribe on this device
          </a>

          <p className="text-sm text-muted">Calendar apps check for changes on their own schedule, so a new appointment can take a few hours to appear there. This screen is always up to date.</p>

          <div className="border-t border-line pt-4" aria-live="polite">
            {reset.error ? (
              <Notice tone="danger" className="mb-3">
                {reset.error}
              </Notice>
            ) : null}
            {confirmReset ? (
              <div className="space-y-3">
                <p className="text-[15px] leading-relaxed text-ink-2">Every calendar using the current address stops getting updates, yours included. You then add the new address again.</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="danger" loading={reset.pending} onClick={onReset}>
                    Reset the address
                  </Button>
                  <Button variant="secondary" disabled={reset.pending} onClick={() => setConfirmReset(false)}>
                    Keep it
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted">Shared it by mistake? Reset it and the old address stops working.</p>
                <Button variant="ghost" onClick={() => setConfirmReset(true)} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
                  Reset link
                </Button>
              </div>
            )}
          </div>
        </div>
      </Dialog>
    </>
  );
}
