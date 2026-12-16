"use client";

import { Mail, MapPin, Phone } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, Notice } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/field";
import { useApiForm } from "@/components/ui/use-api-form";
import { LIMITS, US_STATES } from "@/lib/dto/settings";
import { StepFooter } from "./setup-frame";
import type { DetailsFacts, OnboardingStatus } from "./types";

const FIELDS = ["phone", "addressLine", "city", "region", "postalCode", "ownerName"] as const;

/** Phone, mailing address and the name that signs the emails: required before estimate emails can go out. */
export function DetailsStep({ initial, back, next }: { initial: DetailsFacts; back: string | null; next: string }) {
  const router = useRouter();
  const form = useApiForm<OnboardingStatus>(FIELDS);
  const [v, setV] = useState(initial);
  const set = (patch: Partial<DetailsFacts>) => setV((current) => ({ ...current, ...patch }));
  const err = (name: (typeof FIELDS)[number]) => form.fieldError(name);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = await form.submit("/api/app/onboarding/details", v, { holdPending: true });
    if (result) router.push(next);
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_240px] lg:items-start">
        <Card>
          <CardBody className="space-y-5">
            {form.error ? <Notice tone="danger">{form.error}</Notice> : null}
            <Field label="Your first name" htmlFor="ownerName" hint="Estimate emails are signed with it, so customers know who they are dealing with." error={err("ownerName")}>
              <Input id="ownerName" autoComplete="given-name" autoCapitalize="words" value={v.ownerName} onChange={(e) => set({ ownerName: e.target.value })} maxLength={LIMITS.ownerName} invalid={Boolean(err("ownerName"))} />
            </Field>
            <Field label="Business phone" htmlFor="phone" hint="Customers can tap it on their estimate to call you." error={err("phone")}>
              <Input id="phone" type="tel" inputMode="tel" autoComplete="tel" value={v.phone} onChange={(e) => set({ phone: e.target.value })} maxLength={LIMITS.phone} invalid={Boolean(err("phone"))} />
            </Field>
            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold text-ink">Mailing address</legend>
              <Field label="Street address or PO box" htmlFor="addressLine" error={err("addressLine")}>
                <Input id="addressLine" autoComplete="address-line1" value={v.addressLine} onChange={(e) => set({ addressLine: e.target.value })} maxLength={LIMITS.addressLine} invalid={Boolean(err("addressLine"))} />
              </Field>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_150px_120px]">
                <Field label="City" htmlFor="city" error={err("city")}>
                  <Input id="city" autoComplete="address-level2" value={v.city} onChange={(e) => set({ city: e.target.value })} maxLength={LIMITS.city} invalid={Boolean(err("city"))} />
                </Field>
                <Field label="State" htmlFor="region" error={err("region")}>
                  <Select id="region" autoComplete="address-level1" value={v.region} onChange={(e) => set({ region: e.target.value })} invalid={Boolean(err("region"))}>
                    <option value="">Choose</option>
                    {US_STATES.map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="ZIP code" htmlFor="postalCode" error={err("postalCode")}>
                  <Input id="postalCode" inputMode="numeric" autoComplete="postal-code" value={v.postalCode} onChange={(e) => set({ postalCode: e.target.value })} maxLength={10} invalid={Boolean(err("postalCode"))} />
                </Field>
              </div>
            </fieldset>
          </CardBody>
        </Card>
        <aside className="space-y-3 rounded-(--radius-card) bg-sunken p-4 text-sm leading-relaxed text-ink-2">
          <p className="font-bold text-ink">Why we ask</p>
          <p className="flex gap-2.5">
            <Mail className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
            <span>US law requires a postal address at the bottom of estimate and follow-up emails. Until it is here, estimates wait for you to send them yourself.</span>
          </p>
          <p className="flex gap-2.5">
            <MapPin className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
            <span>A PO box is fine. The address is not shown on your ads or quote page.</span>
          </p>
          <p className="flex gap-2.5">
            <Phone className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
            <span>Your phone number is printed on estimates, for customers who would rather call.</span>
          </p>
        </aside>
      </div>
      <StepFooter back={back}>
        <Button type="submit" size="lg" loading={form.pending} className="w-full sm:w-auto">
          Save and continue
        </Button>
      </StepFooter>
    </form>
  );
}
