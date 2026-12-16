"use client";

import Link from "next/link";
import { Check, Plus, Trash2 } from "lucide-react";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Field, Input, Select, Switch, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { LIMITS, US_STATES, badgeBlocker, badgeRegionBlocker, type BusinessSectionData } from "@/lib/dto/settings";
import { ChipInput } from "./chip-input";
import { SaveBar } from "./save-bar";
import { useSectionForm } from "./use-section-form";

export interface TradeOption {
  id: string;
  name: string;
  trustBadges: string[];
}

interface Props {
  initial: BusinessSectionData;
  trades: TradeOption[];
  timezones: { id: string; label: string }[];
  /** What still blocks estimate emails or publishing, from the saved business. */
  gaps: string[];
}

function Counter({ value, max }: { value: string; max: number }) {
  const near = value.length > max * 0.9;
  return <span className={cn("tabular text-xs", near ? "text-warn" : "text-faint")}>{`${value.length} / ${max}`}</span>;
}

export function BusinessForm({ initial, trades, timezones, gaps }: Props) {
  const form = useSectionForm("business", initial);
  const toast = useToast();
  const v = form.value;
  const err = form.fieldError;
  const trade = trades.find((t) => t.id === v.tradeId) ?? trades[0];
  const tradeChanged = v.tradeId !== initial.tradeId;
  const zones = timezones.some((z) => z.id === v.timezone) ? timezones : [...timezones, { id: v.timezone, label: v.timezone.replace(/_/g, " ") }];

  const trustBadges = trade?.trustBadges ?? [];
  const isTrust = (badge: string) => trustBadges.some((t) => t.toLowerCase() === badge.toLowerCase());
  const customBadges = v.badges.filter((b) => !isTrust(b));

  function toggleBadge(badge: string) {
    const on = v.badges.some((b) => b.toLowerCase() === badge.toLowerCase());
    form.update({ badges: on ? v.badges.filter((b) => b.toLowerCase() !== badge.toLowerCase()) : [...v.badges, badge] });
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await form.save()) toast.success("Business details saved");
  }

  return (
    <form onSubmit={onSubmit} noValidate className="max-w-3xl space-y-6">
      {gaps.length ? (
        <div className="space-y-2">
          {gaps.map((gap) => (
            <Notice key={gap} tone="warn">
              {gap}
            </Notice>
          ))}
        </div>
      ) : null}

      <Notice tone="info" title="Keep it true">
        Your ads, emails and quote page state only what you enter here, word for word. Leave out anything you cannot back up.
      </Notice>

      <Card>
        <CardHeader title="Contact details" description="Shown on your quote page and in every email a customer gets from you." />
        <CardBody className="grid gap-5 sm:grid-cols-2">
          <Field label="Business name" htmlFor="name" error={err("name")} className="sm:col-span-2">
            <Input id="name" value={v.name} onChange={(e) => form.update({ name: e.target.value })} maxLength={LIMITS.name} autoComplete="organization" invalid={Boolean(err("name"))} required />
          </Field>
          <Field label="Phone" htmlFor="phone" error={err("phone")} hint="Customers call this number about their estimate.">
            <Input id="phone" type="tel" inputMode="tel" autoComplete="tel" value={v.phone} onChange={(e) => form.update({ phone: e.target.value })} maxLength={LIMITS.phone} invalid={Boolean(err("phone"))} />
          </Field>
          <Field label="Email customers reply to" htmlFor="email" error={err("email")} hint="Replies to estimate emails go here.">
            <Input id="email" type="email" inputMode="email" autoComplete="email" value={v.email} onChange={(e) => form.update({ email: e.target.value })} maxLength={LIMITS.email} invalid={Boolean(err("email"))} required />
          </Field>
          <Field label="Website" htmlFor="websiteUrl" optional error={err("websiteUrl")} className="sm:col-span-2">
            <Input
              id="websiteUrl"
              inputMode="url"
              autoComplete="url"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="yourbusiness.com"
              value={v.websiteUrl}
              onChange={(e) => form.update({ websiteUrl: e.target.value })}
              maxLength={LIMITS.website}
              invalid={Boolean(err("websiteUrl"))}
            />
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Mailing address"
          description="US law requires it at the bottom of every estimate email. Until it is complete, estimates wait for your review instead of being emailed."
        />
        <CardBody className="grid gap-5 sm:grid-cols-6">
          <Field label="Street address" htmlFor="addressLine" error={err("addressLine")} className="sm:col-span-6" hint="A PO box works too.">
            <Input id="addressLine" autoComplete="address-line1" value={v.addressLine} onChange={(e) => form.update({ addressLine: e.target.value })} maxLength={LIMITS.addressLine} invalid={Boolean(err("addressLine"))} />
          </Field>
          <Field label="City" htmlFor="city" error={err("city")} className="sm:col-span-3">
            <Input id="city" autoComplete="address-level2" value={v.city} onChange={(e) => form.update({ city: e.target.value })} maxLength={LIMITS.city} invalid={Boolean(err("city"))} />
          </Field>
          <Field label="State" htmlFor="region" error={err("region")} className="sm:col-span-1">
            <Select id="region" autoComplete="address-level1" value={v.region} onChange={(e) => form.update({ region: e.target.value })} invalid={Boolean(err("region"))}>
              <option value="">–</option>
              {US_STATES.map((s) => (
                <option key={s.code} value={s.code} title={s.name}>
                  {s.code}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="ZIP code" htmlFor="postalCode" error={err("postalCode")} className="sm:col-span-2">
            <Input id="postalCode" inputMode="numeric" autoComplete="postal-code" value={v.postalCode} onChange={(e) => form.update({ postalCode: e.target.value })} maxLength={10} invalid={Boolean(err("postalCode"))} />
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Trade and time zone" />
        <CardBody className="grid gap-5 sm:grid-cols-2">
          <Field
            label="Trade"
            htmlFor="tradeId"
            error={err("tradeId")}
            hint={
              <>
                Sets the wording and badges suggested to you. Your price book stays as it is: edit it in{" "}
                <Link href="/app/settings/services" className="font-semibold text-ink underline underline-offset-2">
                  Services and prices
                </Link>
                .
              </>
            }
          >
            <Select id="tradeId" value={v.tradeId} onChange={(e) => form.update({ tradeId: e.target.value })} invalid={Boolean(err("tradeId"))}>
              {trades.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Time zone" htmlFor="timezone" error={err("timezone")} hint="Visit times, reminders and dates are shown in this time zone.">
            <Select id="timezone" value={v.timezone} onChange={(e) => form.update({ timezone: e.target.value })} invalid={Boolean(err("timezone"))}>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.label}
                </option>
              ))}
            </Select>
          </Field>
          {tradeChanged ? (
            <Notice tone="warn" className="sm:col-span-2">
              Changing your trade does not change your services or prices. Check them in Services and prices after you save.
            </Notice>
          ) : null}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="About you" />
        <CardBody className="grid gap-5 sm:grid-cols-2">
          <Field label="Your first name" htmlFor="ownerName" error={err("ownerName")} hint="Signs the emails customers get from you.">
            <Input id="ownerName" autoComplete="given-name" value={v.ownerName} onChange={(e) => form.update({ ownerName: e.target.value })} maxLength={LIMITS.ownerName} invalid={Boolean(err("ownerName"))} />
          </Field>
          <Field label="Years in business" htmlFor="yearsInBusiness" optional error={err("yearsInBusiness")} hint="Ads mention years in business only when this is filled in.">
            <Input
              id="yearsInBusiness"
              inputMode="numeric"
              value={v.yearsInBusiness ?? ""}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, "").slice(0, 3);
                form.update({ yearsInBusiness: digits ? Number(digits) : null });
              }}
              invalid={Boolean(err("yearsInBusiness"))}
            />
          </Field>
          <Field
            label="About your business"
            htmlFor="about"
            error={err("about")}
            hint={
              <span className="flex justify-between gap-3">
                <span>A few plain sentences for your quote page: who you are, what you do and where.</span>
                <Counter value={v.about} max={LIMITS.about} />
              </span>
            }
            className="sm:col-span-2"
          >
            <Textarea id="about" rows={5} value={v.about} onChange={(e) => form.update({ about: e.target.value })} maxLength={LIMITS.about} invalid={Boolean(err("about"))} />
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Licence and insurance" description="Ads say licensed or insured only when the switch is on." />
        <CardBody className="space-y-5">
          <Switch id="licensed" label="Licensed" description="You hold the licence your state requires for this work." checked={v.licensed} onChange={(e) => form.update({ licensed: e.target.checked })} />
          {err("licensed") ? (
            <p role="alert" className="-mt-3 text-sm font-medium text-danger">
              {err("licensed")}
            </p>
          ) : null}
          <Switch id="insured" label="Insured" description="You carry liability insurance for the work you do." checked={v.insured} onChange={(e) => form.update({ insured: e.target.checked })} />
          <Field label="Licence number" htmlFor="licenseNumber" optional error={err("licenseNumber")} hint="Printed in ads where state law requires it, for example in California.">
            <Input id="licenseNumber" value={v.licenseNumber} onChange={(e) => form.update({ licenseNumber: e.target.value })} maxLength={LIMITS.licenseNumber} autoCapitalize="characters" invalid={Boolean(err("licenseNumber"))} />
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Where you work" />
        <CardBody className="space-y-5">
          <Field label="Service areas" htmlFor="serviceAreas" error={err("serviceAreas")} hint="Towns, cities or ZIP codes. Press Enter after each one.">
            <ChipInput
              id="serviceAreas"
              values={v.serviceAreas}
              onChange={(serviceAreas) => form.update({ serviceAreas })}
              max={LIMITS.serviceAreas}
              maxLength={LIMITS.serviceArea}
              noun="area"
              placeholder="Add a town or ZIP code"
              invalid={Boolean(err("serviceAreas"))}
              itemError={(i) => err(`serviceAreas.${i}`)}
            />
          </Field>
          <Switch
            id="emergencyService"
            label="We take emergency calls"
            description="Lets your ads and quote page say you handle urgent jobs."
            checked={v.emergencyService}
            onChange={(e) => form.update({ emergencyService: e.target.checked })}
          />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="What you can promise" description="Every line here can appear in your ads, so only include what is true today." />
        <CardBody className="space-y-6">
          <Switch
            id="freeEstimates"
            label="Estimates and estimate visits are free"
            description='The only way "free estimate" ever appears in your ads and on your quote page.'
            checked={v.freeEstimates}
            onChange={(e) => form.update({ freeEstimates: e.target.checked })}
          />

          <fieldset className="space-y-2.5">
            <legend className="text-sm font-semibold text-ink">Proof points</legend>
            <p className="text-sm text-muted">Short facts a customer could check, such as who does the work or how you quote. Up to {LIMITS.usps}.</p>
            {err("usps") ? (
              <p role="alert" className="text-sm font-medium text-danger">
                {err("usps")}
              </p>
            ) : null}
            {v.usps.map((usp, index) => (
              <div key={index} className="space-y-1">
                <div className="flex gap-2">
                  <label htmlFor={`usp-${index}`} className="sr-only">{`Proof point ${index + 1}`}</label>
                  <Input
                    id={`usp-${index}`}
                    value={usp}
                    maxLength={LIMITS.usp}
                    onChange={(e) => form.update({ usps: v.usps.map((u, i) => (i === index ? e.target.value : u)) })}
                    invalid={Boolean(err(`usps.${index}`))}
                  />
                  <Button variant="ghost" className="h-12 w-12 shrink-0 px-0" aria-label={`Remove proof point ${index + 1}`} onClick={() => form.update({ usps: v.usps.filter((_, i) => i !== index) })}>
                    <Trash2 className="size-[18px]" aria-hidden="true" />
                  </Button>
                </div>
                {err(`usps.${index}`) ? (
                  <p role="alert" className="text-sm font-medium text-danger">
                    {err(`usps.${index}`)}
                  </p>
                ) : null}
              </div>
            ))}
            <Button variant="secondary" size="sm" className="h-11" disabled={v.usps.length >= LIMITS.usps} onClick={() => form.update({ usps: [...v.usps, ""] })} icon={<Plus className="size-4" aria-hidden="true" />}>
              Add a proof point
            </Button>
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="text-sm font-semibold text-ink">Badges</legend>
            <p className="text-sm text-muted">Shown on your quote page and in ads. Pick up to {LIMITS.badges}. Badges about free estimates, licences or insurance need their switch above.</p>
            {err("badges") ? (
              <p role="alert" className="text-sm font-medium text-danger">
                {err("badges")}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {trustBadges.map((badge) => {
                const selected = v.badges.some((b) => b.toLowerCase() === badge.toLowerCase());
                const blocker = badgeBlocker(badge, v) ?? badgeRegionBlocker(badge, v.region);
                const disabled = (!selected && (Boolean(blocker) || v.badges.length >= LIMITS.badges)) || false;
                return (
                  <button
                    key={badge}
                    type="button"
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => toggleBadge(badge)}
                    title={!selected && blocker ? blocker : undefined}
                    className={cn(
                      "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--brand) disabled:cursor-not-allowed disabled:opacity-45",
                      selected ? "border-ink bg-ink text-white" : "border-line-strong bg-surface text-ink hover:bg-sunken",
                    )}
                  >
                    {selected ? <Check className="size-4" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
                    {badge}
                  </button>
                );
              })}
            </div>
            <Field label="Your own badges" htmlFor="customBadges" optional>
              <ChipInput
                id="customBadges"
                values={customBadges}
                onChange={(custom) => form.update({ badges: [...v.badges.filter(isTrust), ...custom] })}
                max={Math.max(customBadges.length, LIMITS.badges - (v.badges.length - customBadges.length))}
                maxLength={LIMITS.badge}
                noun="badge"
                placeholder="Type a badge and press Enter"
              />
            </Field>
            {v.badges.map((badge, index) => {
              const problem = err(`badges.${index}`) ?? badgeBlocker(badge, v) ?? badgeRegionBlocker(badge, v.region);
              return problem ? (
                <Notice key={badge} tone="warn">
                  <strong className="font-semibold">{badge}:</strong> {problem}
                </Notice>
              ) : null;
            })}
          </fieldset>
        </CardBody>
      </Card>

      <SaveBar dirty={form.dirty} pending={form.pending} error={form.error} onReset={form.reset} />
    </form>
  );
}
