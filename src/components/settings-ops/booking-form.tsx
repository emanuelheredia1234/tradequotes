"use client";

import type { FormEvent } from "react";
import { SaveBar } from "@/components/settings/save-bar";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Field, Input, Select, Switch } from "@/components/ui/field";
import {
  DAYS_AHEAD_CHOICES,
  NOTICE_HOUR_CHOICES,
  STEP_MINUTE_CHOICES,
  VISIT_MINUTE_CHOICES,
  WINDOW_MINUTE_CHOICES,
  formatDelay,
  formatMinutes,
} from "@/lib/dto/operations";
import type { BookingSettings } from "@/lib/types";
import { cn } from "@/lib/cn";
import { SlotPreviewPanel } from "./slot-preview";
import { TimeOff } from "./time-off";
import { useOperationsForm } from "./use-operations-form";
import { WeeklyHours } from "./weekly-hours";

interface Props {
  booking: BookingSettings;
  /** Business-local date of today, yyyy-mm-dd. */
  today: string;
  /** "Times are Eastern time" */
  timezoneLabel: string;
}

/** Choices plus the stored value, so an unusual saved value is still shown rather than silently changed. */
const withCurrent = (choices: readonly number[], current: number) => [...new Set([...choices, current])].sort((a, b) => a - b);

function NumberField({ id, label, hint, value, min, max, error, onValue }: { id: string; label: string; hint: string; value: number; min: number; max: number; error: string | null; onValue(n: number): void }) {
  return (
    <Field label={label} htmlFor={id} hint={hint} error={error}>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={Number.isFinite(value) ? value : ""}
        invalid={Boolean(error)}
        className="tabular"
        onChange={(event) => onValue(event.target.value === "" ? Number.NaN : Math.floor(Number(event.target.value)))}
      />
    </Field>
  );
}

export function BookingForm({ booking, today, timezoneLabel }: Props) {
  const form = useOperationsForm({ booking });
  const b = form.value.booking;
  const set = (patch: Partial<BookingSettings>) => form.update("booking", patch);
  const err = (path: string) => form.fieldError(`booking.${path}`);
  const stepTooLong = b.slotStepMinutes > b.windowMinutes;
  const noticeTooLong = b.minNoticeHours >= b.maxDaysAhead * 24;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await form.save();
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      {form.error ? <Notice tone="danger" className="mb-6">{form.error}</Notice> : null}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardBody>
              <Switch
                id="booking-on"
                label="Let customers book online"
                description="Right after their estimate, customers pick an arrival window that suits them. You get an email for every booking."
                checked={b.enabled}
                onChange={(event) => set({ enabled: event.target.checked })}
              />
            </CardBody>
          </Card>

          <Card className={cn(!b.enabled && "opacity-70")}>
            <CardHeader title="Visits" description="How long a visit takes and the times you offer." />
            <CardBody className="grid gap-5 sm:grid-cols-2">
              <Field label="A visit takes about" htmlFor="visit-minutes" hint="Shown to the customer so they know how long to set aside." error={err("visitMinutes")}>
                <Select id="visit-minutes" value={b.visitMinutes} onChange={(event) => set({ visitMinutes: Number(event.target.value) })}>
                  {withCurrent(VISIT_MINUTE_CHOICES, b.visitMinutes).map((m) => (
                    <option key={m} value={m}>
                      {formatMinutes(m)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Arrival window" htmlFor="window-minutes" hint="Customers are told you will arrive within this window, for example 9 to 11 am." error={err("windowMinutes")}>
                <Select id="window-minutes" value={b.windowMinutes} onChange={(event) => set({ windowMinutes: Number(event.target.value) })}>
                  {withCurrent(WINDOW_MINUTE_CHOICES, b.windowMinutes).map((m) => (
                    <option key={m} value={m}>
                      {formatMinutes(m)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field
                label="A new window starts every"
                htmlFor="step-minutes"
                hint="Same as the window length means back to back. Shorter means overlapping choices."
                error={err("slotStepMinutes") ?? (stepTooLong ? "Start windows at least as often as one window lasts, or there are gaps nobody can book." : null)}
              >
                <Select id="step-minutes" value={b.slotStepMinutes} invalid={stepTooLong || Boolean(err("slotStepMinutes"))} onChange={(event) => set({ slotStepMinutes: Number(event.target.value) })}>
                  {withCurrent(STEP_MINUTE_CHOICES, b.slotStepMinutes).map((m) => (
                    <option key={m} value={m}>
                      {formatMinutes(m)}
                    </option>
                  ))}
                </Select>
              </Field>
              <NumberField
                id="capacity"
                label="Visits at the same time"
                hint="How many crews or estimators can each take a visit in the same window."
                value={b.capacityPerWindow}
                min={1}
                max={20}
                error={err("capacityPerWindow")}
                onValue={(n) => set({ capacityPerWindow: n })}
              />
              <Field
                label="Notice you need"
                htmlFor="min-notice"
                hint="The soonest a customer can book, counted from now."
                error={err("minNoticeHours") ?? (noticeTooLong ? "This is longer than how far ahead customers can book, so no time could ever be offered." : null)}
              >
                <Select id="min-notice" value={b.minNoticeHours} invalid={noticeTooLong || Boolean(err("minNoticeHours"))} onChange={(event) => set({ minNoticeHours: Number(event.target.value) })}>
                  {withCurrent(NOTICE_HOUR_CHOICES, b.minNoticeHours).map((h) => (
                    <option key={h} value={h}>
                      {h === 0 ? "None, any open time" : formatDelay(h)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Book up to" htmlFor="days-ahead" hint="How far ahead customers can pick a time." error={err("maxDaysAhead")}>
                <Select id="days-ahead" value={b.maxDaysAhead} onChange={(event) => set({ maxDaysAhead: Number(event.target.value) })}>
                  {withCurrent(DAYS_AHEAD_CHOICES, b.maxDaysAhead).map((d) => (
                    <option key={d} value={d}>
                      {d} days ahead
                    </option>
                  ))}
                </Select>
              </Field>
              <NumberField
                id="max-per-day"
                label="Most visits in one day"
                hint="Once a day has this many bookings, it is full."
                value={b.maxPerDay}
                min={1}
                max={50}
                error={err("maxPerDay")}
                onValue={(n) => set({ maxPerDay: n })}
              />
              <div className="sm:col-span-2 sm:border-t sm:border-line sm:pt-5">
                <Switch
                  id="require-phone"
                  label="Ask for a phone number when booking"
                  description="So you can call if you are running late or the address is hard to find."
                  checked={b.requirePhone}
                  onChange={(event) => set({ requirePhone: event.target.checked })}
                />
              </div>
            </CardBody>
          </Card>

          <Card className={cn(!b.enabled && "opacity-70")}>
            <CardHeader title="Weekly hours" description={`When visits can start and end. ${timezoneLabel}.`} />
            <CardBody>
              {err("hours") ? (
                <p role="alert" className="mb-4 text-sm font-medium text-danger">
                  {err("hours")}
                </p>
              ) : null}
              <WeeklyHours hours={b.hours} onChange={(hours) => set({ hours })} error={(path) => err(`hours.${path}`)} />
            </CardBody>
          </Card>

          <Card className={cn(!b.enabled && "opacity-70")}>
            <CardHeader title="Time off" description="Days when nobody can book, such as holidays or time away." />
            <CardBody>
              <TimeOff entries={b.timeOff} onChange={(timeOff) => set({ timeOff })} today={today} error={(path) => err(`timeOff.${path}`) ?? (path.endsWith(".from") ? err("timeOff") : null)} />
            </CardBody>
          </Card>
        </div>

        <div className="lg:sticky lg:top-6">
          <SlotPreviewPanel settings={b} dirty={form.dirty} />
        </div>
      </div>

      <SaveBar dirty={form.dirty} pending={form.pending} error={form.error} onReset={form.reset} />
    </form>
  );
}
