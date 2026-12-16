"use client";

import { Mail, Plus, X } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Switch } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { LIMITS, type NotificationsSectionData } from "@/lib/dto/settings";
import { SaveBar } from "./save-bar";
import { useSectionForm } from "./use-section-form";

// A light check for typing mistakes; the server applies the full rules.
const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Addresses that always get these emails: the account owner and the business's reply-to address. */
interface Always {
  email: string;
  label: string;
}

export function NotificationsForm({ initial, always }: { initial: NotificationsSectionData; always: Always[] }) {
  const form = useSectionForm("notifications", initial);
  const toast = useToast();
  const v = form.value;
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const full = v.emails.length >= LIMITS.notifyEmails;

  function add() {
    const email = draft.trim().toLowerCase();
    if (!email) return;
    if (!LOOKS_LIKE_EMAIL.test(email)) return setDraftError("Enter a full email address, like office@yourbusiness.com.");
    if (always.some((a) => a.email.toLowerCase() === email) || v.emails.includes(email)) return setDraftError("This address already gets these emails.");
    form.update({ emails: [...v.emails, email] });
    setDraft("");
    setDraftError(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      add();
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await form.save()) toast.success("Notifications saved");
  }

  return (
    <form onSubmit={onSubmit} noValidate className="max-w-3xl space-y-6">
      <Card>
        <CardHeader title="What you hear about" description="Emails go out the moment it happens, so you can reply while the customer is still thinking about it." />
        <CardBody className="space-y-5">
          <Switch id="notify-lead" label="New quote requests" description="Who asked, what for, and the estimate they were shown." checked={v.newLead} onChange={(e) => form.update({ newLead: e.target.checked })} />
          <Switch id="notify-booking" label="New bookings" description="When a customer picks a time for a visit, or changes or cancels one." checked={v.newBooking} onChange={(e) => form.update({ newBooking: e.target.checked })} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Who gets them" description={`You, plus up to ${LIMITS.notifyEmails} more people such as your office manager or estimator.`} />
        <CardBody className="space-y-4">
          <ul className="divide-y divide-line rounded-(--radius-control) border border-line">
            {always.map((a) => (
              <li key={a.email} className="flex min-h-14 items-center gap-3 px-4 py-2">
                <Mail className="size-4 shrink-0 text-muted" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-sm text-ink">{a.email}</span>
                <span className="shrink-0 text-xs font-medium text-muted">{a.label}</span>
              </li>
            ))}
            {v.emails.map((email, index) => {
              const problem = form.fieldError(`emails.${index}`);
              return (
                <li key={email} className="flex min-h-14 flex-wrap items-center gap-x-3 px-4 py-1.5">
                  <Mail className="size-4 shrink-0 text-muted" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-sm text-ink">{email}</span>
                  <Button variant="ghost" className="size-11 px-0 hover:text-danger" aria-label={`Stop sending to ${email}`} onClick={() => form.update({ emails: v.emails.filter((e) => e !== email) })}>
                    <X className="size-[18px]" aria-hidden="true" />
                  </Button>
                  {problem ? (
                    <p role="alert" className="w-full pb-1.5 text-sm font-medium text-danger">
                      {problem}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <Field label="Add someone" htmlFor="notify-email" error={draftError ?? form.fieldError("emails")} hint={full ? `That is the most: ${LIMITS.notifyEmails} people besides you.` : "They get the emails turned on above. They cannot sign in."}>
            <div className="flex gap-2">
              <Input
                id="notify-email"
                type="email"
                inputMode="email"
                autoComplete="off"
                placeholder="name@yourbusiness.com"
                value={draft}
                disabled={full}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setDraftError(null);
                }}
                onKeyDown={onKeyDown}
                maxLength={LIMITS.email}
                invalid={Boolean(draftError)}
              />
              <Button variant="secondary" className="h-12 shrink-0" onClick={add} disabled={full || !draft.trim()} icon={<Plus className="size-4" aria-hidden="true" />}>
                Add
              </Button>
            </div>
          </Field>
        </CardBody>
      </Card>

      <SaveBar dirty={form.dirty} pending={form.pending} error={form.error} onReset={form.reset} />
    </form>
  );
}
