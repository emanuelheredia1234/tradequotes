"use client";

import { AlertCircle, Globe, Quote, Search, Star } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ChipInput } from "@/components/settings/chip-input";
import { LeaveGuard } from "@/components/settings/leave-guard";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/field";
import { ProgressBar } from "@/components/ui/progress";
import { useApiForm } from "@/components/ui/use-api-form";
import { usePoll } from "@/components/ui/use-poll";
import { ApiError, api, errorText } from "@/lib/client/api";
import { LIMITS, US_STATES } from "@/lib/dto/settings";
import { StepFooter } from "./setup-frame";
import type { ClaimKey, OnboardingStatus, WebsiteFacts, WebsiteFindings, WebsiteSaveBody, WebsiteScanStatus } from "./types";

interface Props {
  scan: WebsiteScanStatus;
  findings: WebsiteFindings;
  next: string;
}

const FIELDS = ["name", "websiteUrl", "phone", "email", "addressLine", "city", "region", "postalCode", "serviceAreas", "about", "usps"] as const;

const busy = (state: WebsiteScanStatus["state"]) => state === "queued" || state === "running" || state === "retrying";

/**
 * Step one: read the contractor's website, then let them correct what was
 * found and confirm the claims it makes. With no website, or nothing found,
 * the same form starts empty.
 */
export function WebsiteStep({ scan: initialScan, findings, next }: Props) {
  const router = useRouter();
  const [scan, setScan] = useState(initialScan);
  const [shownScan, setShownScan] = useState(initialScan);
  // A refresh after the reading finished brings a new status from the server; it replaces the polled one.
  if (initialScan !== shownScan) {
    setShownScan(initialScan);
    setScan(initialScan);
  }
  // Shown the way contractors type it; the server adds the scheme back.
  const [url, setUrl] = useState(findings.facts.websiteUrl.replace(/^https?:\/\//, "").replace(/\/$/, ""));
  // What the contractor typed into the form. Kept here, above the form, so starting a reading (which hides the
  // form) or its result arriving (which redraws it) never throws their typing away; it wins over what was found.
  const [edits, setEdits] = useState<Partial<WebsiteFacts>>({});
  const [starting, setStarting] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const scanning = busy(scan.state);

  usePoll<OnboardingStatus>("/api/app/onboarding/status", {
    enabled: scanning,
    intervalMs: 1500,
    maxIntervalMs: 5000,
    done: (data) => !busy(data.website.state),
    onData: (data) => {
      setScan(data.website);
      // The form and findings are drawn on the server from what the reading stored.
      if (!busy(data.website.state)) router.refresh();
    },
  });

  async function startScan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!url.trim()) {
      setUrlError("Enter your website address, like yourbusiness.com.");
      return;
    }
    setStarting(true);
    setUrlError(null);
    try {
      const result = await api<OnboardingStatus & { started: boolean }>("/api/app/onboarding/scan", { body: { websiteUrl: url } });
      setScan(result.website);
    } catch (err) {
      setUrlError(err instanceof ApiError && err.fields.websiteUrl ? err.fields.websiteUrl : errorText(err));
    } finally {
      setStarting(false);
    }
  }

  const done = scan.state === "done";

  return (
    <div className="space-y-6">
      <LeaveGuard dirty={Object.keys(edits).length > 0} />
      <Card>
        <CardHeader title="Your website" description="We read your site and fill in your profile, logo, colours and reviews. You check everything before it is used." />
        <CardBody className="space-y-4">
          <form onSubmit={startScan} noValidate className="flex flex-col gap-3 sm:flex-row sm:items-start">
            <div className="min-w-0 flex-1">
              <label htmlFor="site-url" className="sr-only">
                Website address
              </label>
              <Input
                id="site-url"
                type="text"
                inputMode="url"
                autoComplete="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="yourbusiness.com"
                value={url}
                maxLength={LIMITS.website}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setUrlError(null);
                }}
                disabled={scanning}
                invalid={Boolean(urlError)}
                aria-describedby={urlError ? "site-url-error" : undefined}
              />
              {urlError ? (
                <p id="site-url-error" role="alert" className="mt-1.5 text-sm font-medium text-danger">
                  {urlError}
                </p>
              ) : null}
            </div>
            <Button type="submit" variant={done ? "secondary" : "primary"} loading={starting} disabled={scanning} icon={<Search className="size-[18px]" aria-hidden="true" />} className="sm:min-w-44">
              {done || scan.state === "failed" ? "Read it again" : "Read my website"}
            </Button>
          </form>

          <div aria-live="polite">
            {scanning ? (
              <div className="rounded-(--radius-control) bg-sunken p-4">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <p className="font-semibold text-ink">{scan.note ?? "Reading your website"}…</p>
                  <p className="tabular text-muted">{Math.round(scan.pct)}%</p>
                </div>
                <ProgressBar value={scan.pct} label="Reading your website" className="mt-2" />
                <p className="mt-3 text-sm text-muted">
                  This usually takes under a minute. You can{" "}
                  <Link href={next} className="font-semibold text-ink underline underline-offset-4">
                    add photos of your work
                  </Link>{" "}
                  in the meantime and come back.
                </p>
              </div>
            ) : scan.state === "failed" ? (
              <Notice tone="warn" title="We could not read your website">
                {scan.error ?? "Check the address and try again, or fill in your details below by hand."}
              </Notice>
            ) : done ? (
              <p className="flex items-center gap-2 text-sm font-medium text-ok">
                <Globe className="size-4" aria-hidden="true" />
                Finished reading {findings.facts.websiteUrl.replace(/^https?:\/\//, "").replace(/\/$/, "") || "your website"}. Check what we found below.
              </p>
            ) : (
              <p className="text-sm text-muted">No website? Skip this and fill in your details below.</p>
            )}
          </div>
        </CardBody>
      </Card>

      {scanning ? null : (
        <FactsForm
          key={`${scan.state}:${findings.claims.length}`}
          findings={findings}
          edits={edits}
          onEdit={(patch) => setEdits((current) => ({ ...current, ...patch }))}
          onSaved={() => setEdits({})}
          url={url}
          found={done}
          next={next}
        />
      )}
    </div>
  );
}

function Stars({ rating }: { rating: number }) {
  return (
    <span className="inline-flex items-center gap-0.5 text-warn" aria-label={`${rating} out of 5 stars`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star key={i} className="size-3.5" fill={i < rating ? "currentColor" : "none"} aria-hidden="true" />
      ))}
    </span>
  );
}

interface FactsFormProps {
  findings: WebsiteFindings;
  /** Fields the contractor changed and has not saved yet. */
  edits: Partial<WebsiteFacts>;
  onEdit: (patch: Partial<WebsiteFacts>) => void;
  onSaved: () => void;
  url: string;
  found: boolean;
  next: string;
}

function FactsForm({ findings, edits, onEdit, onSaved, url, found, next }: FactsFormProps) {
  const router = useRouter();
  const form = useApiForm<OnboardingStatus>(FIELDS);
  const [facts, setFacts] = useState<WebsiteFacts>(() => ({ ...findings.facts, ...edits }));

  const [accepted, setAccepted] = useState<Set<ClaimKey>>(() => new Set(findings.claims.filter((c) => c.preselected).map((c) => c.key)));
  // Strengths are only offered right after a reading: before one, they are whatever the contractor set in Settings.
  const strengths = found ? findings.strengths : [];
  const [keptStrengths, setKeptStrengths] = useState<Set<string>>(() => new Set(strengths));
  const [keptReviews, setKeptReviews] = useState<Set<string>>(() => new Set(findings.reviews.map((r) => r.text)));
  const flip = (set: Set<string>, value: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  };
  const set = (patch: Partial<WebsiteFacts>) => {
    setFacts((current) => ({ ...current, ...patch }));
    onEdit(patch);
  };
  const anythingFound =
    found && (Boolean(findings.logoUrl) || findings.colorsFromSite || findings.reviews.length > 0 || findings.claims.length > 0 || Boolean(findings.facts.phone || findings.facts.about));

  function toggle(key: ClaimKey, on: boolean) {
    setAccepted((current) => {
      const nextSet = new Set(current);
      if (on) nextSet.add(key);
      else {
        nextSet.delete(key);
        // A claim that depends on this one cannot stand without it.
        for (const claim of findings.claims) if (claim.requires === key) nextSet.delete(claim.key);
      }
      return nextSet;
    });
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body: WebsiteSaveBody = {
      facts: { ...facts, websiteUrl: url },
      acceptClaims: findings.claims.length ? [...accepted] : null,
      keepReviews: findings.reviews.length ? [...keptReviews] : null,
      keepStrengths: strengths.length ? [...keptStrengths] : null,
    };
    const result = await form.submit("/api/app/onboarding/website", body, { holdPending: true });
    if (result) {
      onSaved();
      router.push(next);
    }
  }

  const err = (name: (typeof FIELDS)[number]) => form.fieldError(name);

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-6">
      {found && !anythingFound ? (
        <Notice tone="info" title="Your website did not have much we could use">
          That is fine. Fill in the details below; it takes a couple of minutes.
        </Notice>
      ) : null}

      {found && (findings.logoUrl || findings.colorsFromSite) ? (
        <Card>
          <CardHeader title="Logo and colours" description="Taken from your website. You can change them in the brand step." />
          <CardBody className="flex flex-wrap items-center gap-5">
            {findings.logoUrl ? (
              <div className="flex h-16 w-32 items-center justify-center rounded-xl border border-line bg-[repeating-conic-gradient(#f0ede5_0%_25%,#fff_0%_50%)] bg-size-[16px_16px] p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={findings.logoUrl} alt="Logo from your website" className="max-h-full max-w-full object-contain" />
              </div>
            ) : null}
            {findings.colorsFromSite ? (
              <div className="flex items-center gap-2" role="img" aria-label="Your colours from the website">
                {(["primary", "accent", "ink", "paper"] as const).map((key) => (
                  <span key={key} className="size-10 rounded-full border border-black/10 shadow-sm" style={{ background: findings.colors[key] }} />
                ))}
              </div>
            ) : null}
          </CardBody>
        </Card>
      ) : null}

      {findings.claims.length ? (
        <Card className="border-warn/40">
          <CardHeader
            title="Please confirm these"
            description="Your website seems to say the following. Your ads and quote page only say what you tick here, so leave out anything that is not true today."
          />
          <CardBody className="space-y-4">
            {findings.claims.map((claim) => {
              const blocked = claim.requires !== null && findings.claims.some((c) => c.key === claim.requires) && !accepted.has(claim.requires);
              return (
                <Checkbox
                  key={claim.key}
                  id={`claim-${claim.key}`}
                  label={claim.label}
                  description={blocked ? "Tick the one above first." : claim.detail}
                  checked={accepted.has(claim.key)}
                  disabled={blocked}
                  onChange={(e) => toggle(claim.key, e.target.checked)}
                  className="min-h-11"
                />
              );
            })}
          </CardBody>
        </Card>
      ) : null}

      {strengths.length ? (
        <Card>
          <CardHeader title="What your website says you do well" description="Your ads can mention these. Untick anything that is not true today." />
          <CardBody className="space-y-4">
            {err("usps") ? <p className="text-sm font-medium text-danger">{err("usps")}</p> : null}
            {strengths.map((usp, i) => (
              <Checkbox key={usp} id={`usp-${i}`} label={usp} checked={keptStrengths.has(usp)} onChange={(e) => setKeptStrengths((set) => flip(set, usp, e.target.checked))} className="min-h-11" />
            ))}
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="Your details" description={anythingFound ? "Filled in from your website where we could. Correct anything that is wrong." : "Customers see these on your quote page and estimates."} />
        <CardBody className="space-y-5">
          {form.error ? (
            <Notice tone="danger">
              <span className="inline-flex items-start gap-2">
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                {form.error}
              </span>
            </Notice>
          ) : null}
          <Field label="Business name" htmlFor="name" error={err("name")}>
            <Input id="name" value={facts.name} onChange={(e) => set({ name: e.target.value })} maxLength={LIMITS.name} autoComplete="organization" invalid={Boolean(err("name"))} />
          </Field>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Phone" htmlFor="phone" optional hint="Shown on your quote page and estimates." error={err("phone")}>
              <Input id="phone" type="tel" inputMode="tel" autoComplete="tel" value={facts.phone} onChange={(e) => set({ phone: e.target.value })} maxLength={LIMITS.phone} invalid={Boolean(err("phone"))} />
            </Field>
            <Field label="Email for replies" htmlFor="email" hint="Customer replies to estimate emails go here." error={err("email")}>
              <Input id="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" value={facts.email} onChange={(e) => set({ email: e.target.value })} maxLength={LIMITS.email} invalid={Boolean(err("email"))} />
            </Field>
          </div>
          <fieldset className="space-y-3">
            <legend className="text-sm font-semibold text-ink">Mailing address</legend>
            <p className="-mt-1 text-sm text-muted">Printed at the bottom of estimate emails, as the law requires. It is not shown on ads.</p>
            <Field label="Street address or PO box" htmlFor="addressLine" error={err("addressLine")}>
              <Input id="addressLine" autoComplete="address-line1" value={facts.addressLine} onChange={(e) => set({ addressLine: e.target.value })} maxLength={LIMITS.addressLine} invalid={Boolean(err("addressLine"))} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_150px_120px]">
              <Field label="City" htmlFor="city" error={err("city")}>
                <Input id="city" autoComplete="address-level2" value={facts.city} onChange={(e) => set({ city: e.target.value })} maxLength={LIMITS.city} invalid={Boolean(err("city"))} />
              </Field>
              <Field label="State" htmlFor="region" error={err("region")}>
                <Select id="region" autoComplete="address-level1" value={facts.region} onChange={(e) => set({ region: e.target.value })} invalid={Boolean(err("region"))}>
                  <option value="">Choose</option>
                  {US_STATES.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="ZIP code" htmlFor="postalCode" error={err("postalCode")}>
                <Input id="postalCode" inputMode="numeric" autoComplete="postal-code" value={facts.postalCode} onChange={(e) => set({ postalCode: e.target.value })} maxLength={10} invalid={Boolean(err("postalCode"))} />
              </Field>
            </div>
          </fieldset>
          <Field label="Areas you serve" htmlFor="serviceAreas" optional hint="Towns, cities or ZIP codes. Press Enter after each one." error={err("serviceAreas")}>
            <ChipInput id="serviceAreas" values={facts.serviceAreas} onChange={(serviceAreas) => set({ serviceAreas })} max={LIMITS.serviceAreas} maxLength={LIMITS.serviceArea} noun="area" invalid={Boolean(err("serviceAreas"))} />
          </Field>
          <Field label="About your business" htmlFor="about" optional hint="A few sentences in your own words. Shown on your quote page." error={err("about")}>
            <Textarea id="about" value={facts.about} onChange={(e) => set({ about: e.target.value })} maxLength={LIMITS.about} rows={4} invalid={Boolean(err("about"))} />
          </Field>
        </CardBody>
      </Card>

      {findings.reviews.length ? (
        <Card>
          <CardHeader title="Reviews from your website" description="Copied word for word. The ones you keep can appear on your quote page and in review ads." />
          <CardBody>
            <ul className="space-y-4">
              {findings.reviews.map((review, i) => (
                <li key={i} className="rounded-(--radius-control) bg-sunken p-4">
                  <Checkbox
                    id={`review-${i}`}
                    label={`Use this review from ${review.author}`}
                    checked={keptReviews.has(review.text)}
                    onChange={(e) => setKeptReviews((set) => flip(set, review.text, e.target.checked))}
                    className="mb-2 min-h-11"
                  />
                  <Quote className="size-4 text-faint" aria-hidden="true" />
                  <blockquote className="mt-1 text-[15px] leading-relaxed text-ink">{review.text}</blockquote>
                  <p className="mt-2 flex items-center gap-2 text-sm text-muted">
                    <Stars rating={review.rating} />
                    <span>{review.author}</span>
                  </p>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      ) : null}

      <StepFooter skip={next}>
        <Button type="submit" size="lg" loading={form.pending} className="w-full sm:w-auto">
          Save and continue
        </Button>
      </StepFooter>
    </form>
  );
}
