"use client";

import { useState, useSyncExternalStore, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/field";
import { hardNavigate } from "@/components/ui/hard-navigate";
import { useApiForm } from "@/components/ui/use-api-form";

const FIELDS = ["name", "websiteUrl", "tradeId", "timezone"] as const;

interface Option {
  id: string;
  name: string;
}

interface Props {
  trades: Option[];
  defaultTrade: string;
  timezones: { id: string; label: string }[];
}

const noSubscription = () => () => undefined;
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function SetupForm({ trades, defaultTrade, timezones }: Props) {
  const form = useApiForm<{ redirect: string }>(FIELDS);

  // The browser's zone is only known on the client. Reading it through an external
  // store keeps the server render and hydration identical, then preselects it.
  const detected = useSyncExternalStore(noSubscription, browserTimeZone, () => null);
  const [chosenZone, setChosenZone] = useState<string | null>(null);
  const timezone = chosenZone ?? (timezones.some((zone) => zone.id === detected) ? detected : null) ?? timezones[0].id;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const result = await form.submit(
      "/api/app/business",
      { name: data.get("name"), websiteUrl: data.get("websiteUrl"), tradeId: data.get("tradeId"), timezone },
      { holdPending: true },
    );
    // The shell around this page must be rebuilt: it now has a business and shows its navigation.
    if (result) hardNavigate(result.redirect);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      {form.error ? <Notice tone="danger">{form.error}</Notice> : null}

      <Field label="Business name" htmlFor="name" hint="As customers know it. It appears on your ads, quote page and emails." error={form.fieldError("name")}>
        <Input id="name" name="name" type="text" autoComplete="organization" autoCapitalize="words" required minLength={2} maxLength={120} invalid={Boolean(form.fieldError("name"))} />
      </Field>

      <Field
        label="Website"
        htmlFor="websiteUrl"
        optional
        hint="We will read it to set up your profile."
        error={form.fieldError("websiteUrl")}
      >
        <Input
          id="websiteUrl"
          name="websiteUrl"
          type="text"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="yourbusiness.com"
          maxLength={300}
          invalid={Boolean(form.fieldError("websiteUrl"))}
        />
      </Field>

      <Field label="Trade" htmlFor="tradeId" hint="Sets your starting price list and quote questions." error={form.fieldError("tradeId")}>
        <Select id="tradeId" name="tradeId" defaultValue={defaultTrade} invalid={Boolean(form.fieldError("tradeId"))}>
          {trades.map((trade) => (
            <option key={trade.id} value={trade.id}>
              {trade.name}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Time zone" htmlFor="timezone" hint="Used for booking times and reminders." error={form.fieldError("timezone")}>
        <Select id="timezone" name="timezone" value={timezone} onChange={(event) => setChosenZone(event.target.value)} invalid={Boolean(form.fieldError("timezone"))}>
          {timezones.map((zone) => (
            <option key={zone.id} value={zone.id}>
              {zone.label}
            </option>
          ))}
        </Select>
      </Field>

      <Button type="submit" size="lg" full loading={form.pending}>
        Continue
      </Button>
    </form>
  );
}
