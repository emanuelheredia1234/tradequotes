"use client";

import { Clock, Mail, ShieldCheck } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { SaveBar } from "@/components/settings/save-bar";
import { MoneyInput } from "@/components/price-book/money-input";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Field, Select, Switch, Textarea } from "@/components/ui/field";
import {
  FOLLOW_UP_CHOICES,
  MAX_DISCLAIMER,
  MAX_FOLLOW_UPS,
  MAX_REMINDERS,
  MIN_SENDING_HOURS,
  RECOMMENDED_FOLLOW_UPS,
  RECOMMENDED_REMINDERS,
  REMINDER_CHOICES,
  VALID_DAY_CHOICES,
  formatDelay,
  formatHourOfDay,
} from "@/lib/dto/operations";
import type { EstimateSettings, FollowUpSettings } from "@/lib/types";
import { cn } from "@/lib/cn";
import { DelayChips } from "./delay-chips";
import { useOperationsForm } from "./use-operations-form";

interface Props {
  estimate: EstimateSettings;
  followUps: FollowUpSettings;
  /** "Eastern time", for the sending-hours hint. */
  timezoneLabel: string;
}

/** The cap a contractor gets when switching it on with nothing typed yet. */
const DEFAULT_CAP_CENTS = 2_500_000;
const HOURS = Array.from({ length: 25 }, (_, h) => h);

function ModeChoice({
  checked,
  onSelect,
  title,
  children,
  icon,
}: {
  checked: boolean;
  onSelect(): void;
  title: string;
  children: ReactNode;
  icon: ReactNode;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer gap-3 rounded-(--radius-control) border p-4 transition-colors has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-(--brand)/20",
        checked
          ? "border-(--brand) bg-brand-soft/60"
          : "border-line-strong bg-surface hover:border-ink/35",
      )}
    >
      <input
        type="radio"
        name="estimate-mode"
        className="mt-1 size-5 shrink-0 accent-(--brand)"
        checked={checked}
        onChange={onSelect}
      />
      <span className="min-w-0">
        <span className="flex items-center gap-2 font-semibold text-ink">
          {icon}
          {title}
        </span>
        <span className="mt-0.5 block text-sm leading-relaxed text-muted">
          {children}
        </span>
      </span>
    </label>
  );
}

export function EstimatesForm({ estimate, followUps, timezoneLabel }: Props) {
  const form = useOperationsForm({ estimate, followUps });
  const e = form.value.estimate;
  const f = form.value.followUps;
  // The amount box can hold text that is not an amount yet; that must not be saved as "no cap".
  const [capText, setCapText] = useState<string | null>(null);
  const capInvalid = e.autoSendMaxCents === null && capText !== null;
  const [lastCap, setLastCap] = useState(
    estimate.autoSendMaxCents ?? DEFAULT_CAP_CENTS,
  );
  const capOn = e.autoSendMaxCents !== null || capInvalid;

  const recommended = RECOMMENDED_FOLLOW_UPS.join() === f.stepsHours.join();
  const sendingHours = f.quietEnd - f.quietStart;
  const lateSteps = f.enabled ? f.stepsHours.filter((h) => h >= e.validDays * 24) : [];

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (capInvalid) return;
    if (await form.save()) setCapText(null);
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-6">
      {form.error ? <Notice tone="danger">{form.error}</Notice> : null}

      <Card>
        <CardHeader
          title="Sending estimates"
          description="What happens when a customer finishes the quote form."
        />
        <CardBody className="space-y-6">
          <fieldset className="space-y-3">
            <legend className="mb-3 text-sm font-semibold text-ink">
              When an estimate is ready
            </legend>
            <div className="grid gap-3 md:grid-cols-2">
              <ModeChoice
                checked={e.mode === "auto"}
                onSelect={() => form.update("estimate", { mode: "auto" })}
                title="Send it right away"
                icon={<Mail className="size-4 text-muted" aria-hidden="true" />}
              >
                The customer gets their price range by email within a minute,
                while they are still interested.
              </ModeChoice>
              <ModeChoice
                checked={e.mode === "review"}
                onSelect={() => form.update("estimate", { mode: "review" })}
                title="Hold every estimate for me"
                icon={
                  <ShieldCheck
                    className="size-4 text-muted"
                    aria-hidden="true"
                  />
                }
              >
                Each estimate waits in Requests until you check it and tap Send.
              </ModeChoice>
            </div>
          </fieldset>

          <div
            className={cn(
              "space-y-3 rounded-(--radius-control) bg-paper p-4",
              e.mode === "review" && "opacity-60",
            )}
          >
            <Switch
              id="cap-on"
              label="Always hold large estimates for me"
              description={
                e.mode === "review"
                  ? "Every estimate already waits for you."
                  : "Estimates whose high end is above this amount wait for your review, even when the rest go out on their own."
              }
              checked={capOn}
              disabled={e.mode === "review"}
              onChange={(event) => {
                setCapText(null);
                form.update("estimate", {
                  autoSendMaxCents: event.target.checked ? lastCap : null,
                });
              }}
            />
            {capOn && e.mode === "auto" ? (
              <Field
                label="Hold estimates above"
                htmlFor="cap-amount"
                error={
                  capInvalid
                    ? "Enter an amount in dollars, like 25000."
                    : form.fieldError("estimate.autoSendMaxCents")
                }
                className="max-w-xs"
              >
                <MoneyInput
                  id="cap-amount"
                  cents={e.autoSendMaxCents}
                  invalid={
                    capInvalid ||
                    Boolean(form.fieldError("estimate.autoSendMaxCents"))
                  }
                  onCents={(cents, text) => {
                    setCapText(cents === null ? text : null);
                    if (cents !== null) setLastCap(cents);
                    form.update("estimate", { autoSendMaxCents: cents });
                  }}
                />
              </Field>
            ) : null}
          </div>

          <Field
            label="Estimates are valid for"
            htmlFor="valid-days"
            hint="Printed on every estimate, with the date it ends."
            error={form.fieldError("estimate.validDays")}
            className="max-w-xs"
          >
            <Select
              id="valid-days"
              value={e.validDays}
              onChange={(event) =>
                form.update("estimate", {
                  validDays: Number(event.target.value),
                })
              }
            >
              {[...new Set([...VALID_DAY_CHOICES, e.validDays])]
                .sort((a, b) => a - b)
                .map((days) => (
                  <option key={days} value={days}>
                    {days} days
                  </option>
                ))}
            </Select>
          </Field>

          <div className="space-y-5 border-t border-line pt-5">
            <Switch
              id="show-tiers"
              label="Show good, better and best options"
              description="When a service asks about grade or material, the customer also sees the price for the cheaper and the more expensive choice."
              checked={e.showTiers}
              onChange={(event) =>
                form.update("estimate", { showTiers: event.target.checked })
              }
            />
            <Switch
              id="price-book-only"
              label="Only quote what is in my price book"
              description="If a customer also asks for work your price book does not cover, leave it out of the instant price for you to quote. When this is off, a range for that work is added and the estimate waits for your review."
              checked={e.priceBookOnly}
              onChange={(event) =>
                form.update("estimate", { priceBookOnly: event.target.checked })
              }
            />
          </div>

          <Field
            label="Note under every estimate"
            htmlFor="disclaimer"
            optional
            hint={`Shown to every customer below the price. ${e.disclaimer.length}/${MAX_DISCLAIMER} characters.`}
            error={form.fieldError("estimate.disclaimer")}
          >
            <Textarea
              id="disclaimer"
              rows={3}
              maxLength={MAX_DISCLAIMER}
              value={e.disclaimer}
              onChange={(event) =>
                form.update("estimate", { disclaimer: event.target.value })
              }
            />
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Follow-ups"
          description="Friendly reminders to customers who have their estimate but have not booked yet."
        />
        <CardBody className="space-y-6">
          <Switch
            id="follow-ups-on"
            label="Send follow-up emails"
            description="Follow-ups stop by themselves when the customer books, replies “not now” or unsubscribes."
            checked={f.enabled}
            onChange={(event) =>
              form.update("followUps", { enabled: event.target.checked })
            }
          />

          <div
            className={cn(
              "space-y-6",
              !f.enabled && "pointer-events-none opacity-55",
            )}
            aria-disabled={!f.enabled || undefined}
          >
            <div className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm font-semibold text-ink">
                  Send a follow-up after
                </p>
                <p className="text-sm text-muted">
                  Up to {MAX_FOLLOW_UPS}, counted from when the estimate was
                  sent.
                </p>
              </div>
              <DelayChips
                values={f.stepsHours}
                onChange={(stepsHours) =>
                  form.update("followUps", { stepsHours })
                }
                choices={FOLLOW_UP_CHOICES}
                max={MAX_FOLLOW_UPS}
                format={formatDelay}
                describe={(h) => `Follow-up after ${formatDelay(h)}`}
                order="ascending"
                addLabel="Add a follow-up after"
                disabled={!f.enabled}
                invalid={Boolean(form.fieldError("followUps.stepsHours"))}
              />
              {lateSteps.length ? (
                // The scheduler never sends a follow-up after the estimate's end date; say so rather than let it silently vanish.
                <p className="text-sm font-medium text-warn">
                  Estimates end after {e.validDays} days, so the follow-up after{" "}
                  {lateSteps.map(formatDelay).join(" and ")} is never sent.
                  Remove it or keep estimates valid for longer.
                </p>
              ) : null}
              {form.errorsUnder("followUps.stepsHours").length ? (
                <p role="alert" className="text-sm font-medium text-danger">
                  {form.errorsUnder("followUps.stepsHours")[0]}
                </p>
              ) : null}
              {!recommended ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="-ml-2 h-10 text-brand-strong"
                  disabled={!f.enabled}
                  onClick={() =>
                    form.update("followUps", {
                      stepsHours: [...RECOMMENDED_FOLLOW_UPS],
                    })
                  }
                >
                  Use the recommended timing:{" "}
                  {RECOMMENDED_FOLLOW_UPS.map(formatDelay).join(", ")}
                </Button>
              ) : (
                <p className="text-sm text-muted">
                  This is the recommended timing.
                </p>
              )}
            </div>

            <Switch
              id="expiry-reminder"
              label="Remind them before the estimate runs out"
              description="One email two days before the end date, with the real date in it."
              checked={f.expiryReminder}
              disabled={!f.enabled}
              onChange={(event) =>
                form.update("followUps", {
                  expiryReminder: event.target.checked,
                })
              }
            />
          </div>

          <div className="border-t border-line pt-5">
            <fieldset className="space-y-2">
              <legend className="flex items-center gap-2 text-sm font-semibold text-ink">
                <Clock className="size-4 text-muted" aria-hidden="true" />
                Hours when emails may go out
              </legend>
              <p className="text-sm text-muted">
                Follow-ups and reminders due at night wait until the morning.{" "}
                {timezoneLabel}.
              </p>
              <div className="flex flex-wrap items-end gap-3 pt-1">
                <Field label="From" htmlFor="quiet-start" className="w-36">
                  <Select
                    id="quiet-start"
                    value={f.quietStart}
                    invalid={Boolean(form.fieldError("followUps.quietStart"))}
                    onChange={(event) =>
                      form.update("followUps", {
                        quietStart: Number(event.target.value),
                        quietEnd: f.quietEnd,
                      })
                    }
                  >
                    {HOURS.slice(0, 24).map((h) => (
                      <option key={h} value={h}>
                        {formatHourOfDay(h)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Until" htmlFor="quiet-end" className="w-36">
                  <Select
                    id="quiet-end"
                    value={f.quietEnd}
                    invalid={
                      Boolean(form.fieldError("followUps.quietEnd")) ||
                      sendingHours < MIN_SENDING_HOURS
                    }
                    onChange={(event) =>
                      form.update("followUps", {
                        quietEnd: Number(event.target.value),
                        quietStart: f.quietStart,
                      })
                    }
                  >
                    {HOURS.slice(1).map((h) => (
                      <option key={h} value={h}>
                        {formatHourOfDay(h)}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              {sendingHours < MIN_SENDING_HOURS ||
              form.fieldError("followUps.quietEnd") ? (
                <p role="alert" className="text-sm font-medium text-danger">
                  {form.fieldError("followUps.quietEnd") ??
                    `Leave at least ${MIN_SENDING_HOURS} hours a day for emails to go out.`}
                </p>
              ) : null}
            </fieldset>
          </div>

          <div className="space-y-2 border-t border-line pt-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-semibold text-ink">
                Appointment reminders
              </p>
              <p className="text-sm text-muted">
                Up to {MAX_REMINDERS}, before each booked visit.
              </p>
            </div>
            <DelayChips
              values={f.reminderHours}
              onChange={(reminderHours) =>
                form.update("followUps", { reminderHours })
              }
              choices={REMINDER_CHOICES}
              max={MAX_REMINDERS}
              format={(h) => `${formatDelay(h)} before`}
              describe={(h) => `Reminder ${formatDelay(h)} before`}
              order="descending"
              addLabel="Add a reminder"
              invalid={Boolean(form.fieldError("followUps.reminderHours"))}
            />
            {form.fieldError("followUps.reminderHours") ? (
              <p role="alert" className="text-sm font-medium text-danger">
                {form.fieldError("followUps.reminderHours")}
              </p>
            ) : f.reminderHours.length === 0 ? (
              <p className="text-sm text-warn">
                Customers get no reminder before a visit. A reminder the day
                before and another a few hours before help them be home on time.
              </p>
            ) : RECOMMENDED_REMINDERS.join() !== f.reminderHours.join() ? (
              <Button
                variant="ghost"
                size="sm"
                className="-ml-2 h-10 text-brand-strong"
                onClick={() =>
                  form.update("followUps", {
                    reminderHours: [...RECOMMENDED_REMINDERS],
                  })
                }
              >
                Use the recommended reminders:{" "}
                {RECOMMENDED_REMINDERS.map((h) => formatDelay(h)).join(" and ")}{" "}
                before
              </Button>
            ) : null}
          </div>
        </CardBody>
      </Card>

      <SaveBar
        dirty={form.dirty || capInvalid}
        pending={form.pending}
        error={
          capInvalid
            ? "Enter the amount for holding large estimates."
            : form.error
        }
        onReset={() => {
          setCapText(null);
          form.reset();
        }}
      />
    </form>
  );
}
