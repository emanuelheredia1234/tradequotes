"use client";

import { ExternalLink } from "lucide-react";
import type { FormEvent } from "react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Switch, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { buttonClass } from "@/components/ui/button";
import { LIMITS, type FormSectionData } from "@/lib/dto/settings";
import { SaveBar } from "./save-bar";
import { useSectionForm } from "./use-section-form";

interface Props {
  initial: FormSectionData;
  /** What the form says when headline and sub-headline are left empty. */
  placeholders: { headline: string; subhead: string };
  quotePath: string;
}

export function QuoteFormSettings({ initial, placeholders, quotePath }: Props) {
  const form = useSectionForm("form", initial);
  const toast = useToast();
  const v = form.value;
  const err = form.fieldError;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await form.save()) toast.success("Quote form saved");
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-6">
      <Card>
        <CardHeader
          title="What your quote page says"
          description="Leave the headline or sub-headline empty to use the wording shown in grey."
          action={
            <a href={quotePath} target="_blank" rel="noopener" className={buttonClass({ variant: "secondary", size: "sm", className: "h-11" })}>
              <ExternalLink className="size-4" aria-hidden="true" />
              See your quote page
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          }
        />
        <CardBody className="space-y-5">
          <Field label="Headline" htmlFor="form-headline" optional error={err("headline")}>
            <Input id="form-headline" value={v.headline} placeholder={placeholders.headline} maxLength={LIMITS.headline} onChange={(e) => form.update({ headline: e.target.value })} invalid={Boolean(err("headline"))} />
          </Field>
          <Field label="Sub-headline" htmlFor="form-subhead" optional error={err("subhead")}>
            <Input id="form-subhead" value={v.subhead} placeholder={placeholders.subhead} maxLength={LIMITS.subhead} onChange={(e) => form.update({ subhead: e.target.value })} invalid={Boolean(err("subhead"))} />
          </Field>
          <Field label="Thank-you message" htmlFor="form-thanks" optional error={err("thankYou")} hint="Shown after someone sends a request. Say what happens next, and only promise what you will do.">
            <Textarea id="form-thanks" rows={3} value={v.thankYou} maxLength={LIMITS.thankYou} onChange={(e) => form.update({ thankYou: e.target.value })} invalid={Boolean(err("thankYou"))} />
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="What it asks and shows" />
        <CardBody className="space-y-5">
          <Switch id="form-phone" label="Require a phone number" description="When off, customers may leave their number out and you reply by email." checked={v.requirePhone} onChange={(e) => form.update({ requirePhone: e.target.checked })} />
          <Switch id="form-gallery" label="Show photos of your work" description="Your best finished-work photos, above the form." checked={v.showGallery} onChange={(e) => form.update({ showGallery: e.target.checked })} />
          <Switch id="form-reviews" label="Show your reviews" description="Up to three of your 4 and 5 star reviews, word for word." checked={v.showReviews} onChange={(e) => form.update({ showReviews: e.target.checked })} />
        </CardBody>
      </Card>

      <SaveBar dirty={form.dirty} pending={form.pending} error={form.error} onReset={form.reset} />
    </form>
  );
}
