"use client";

import { ArrowLeft, ArrowRight, ChevronRight, Pencil, Phone } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { LeadSubmission, LeadSubmissionResult, PublicService, QuoteFormConfig } from "@/lib/api";
import { ApiError, api, errorText } from "@/lib/client/api";
import { cn } from "@/lib/cn";
import { formatPhone, telHref } from "@/lib/format";
import { TIMING_LABELS } from "@/lib/labels";
import type { LeadTiming, ServiceQuestion } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/field";
import { sendEvent, visitorId } from "../analytics";
import { PhotoPicker, uploadWithProgress, usePhotoUploads } from "../photo-uploads";
import { ChoiceGroup } from "./choices";
import { clearDraft, emptyDraft, loadDraft, saveDraft, type QuoteDraft, type Step } from "./draft";
import { stepOfField, toSubmission, validateStep } from "./rules";

interface Props {
  config: QuoteFormConfig;
  embedded: boolean;
  /** Tracked-link code from the ad or post that brought the visitor. */
  src: string | null;
  utm: LeadSubmission["utm"];
}

const MAX_PHOTOS = 8;
const TIMING_ORDER: readonly LeadTiming[] = ["asap", "two_weeks", "flexible", "researching"];
const STEP_TITLES: Record<Step, string> = {
  1: "What do you need?",
  2: "Where and when?",
  3: "Where should we send your estimate?",
};

/** Placeholder the server renders; the real draft (saved or new) replaces it on the client. */
const BLANK: QuoteDraft = { ...emptyDraft(), draftKey: "", openedAt: 0 };

let viewSent = false;

/**
 * The three-step quote request form. Answers are kept in session storage so
 * a reload, a trip to the photo picker or an accidental back does not lose
 * them; a completed request clears them.
 */
export function QuoteForm(props: Props) {
  const slug = props.config.business.slug;
  const [restored, setRestored] = useState<QuoteDraft | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const saved = loadDraft(slug);
    // Reading browser storage has to wait for the client; the form renders empty on the server.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (saved) setRestored(saved);
    if (!viewSent) {
      viewSent = true;
      sendEvent(slug, "form_view", {
        src: props.src,
        meta: { embedded: props.embedded },
      });
    }
  }, [slug, props.src, props.embedded]);

  // A contractor's own website sizes the iframe from these messages.
  useEffect(() => {
    const node = root.current;
    if (!props.embedded || !node || window.parent === window) return;
    let last = 0;
    const post = () => {
      const height = Math.ceil(node.getBoundingClientRect().height);
      if (height === last) return;
      last = height;
      window.parent.postMessage({ type: "tradequotes:height", height }, "*");
    };
    const observer = new ResizeObserver(post);
    observer.observe(node);
    post();
    return () => observer.disconnect();
  }, [props.embedded]);

  return (
    // In a frame the padding keeps the card's border and shadow inside the height reported to the parent page.
    <div ref={root} className={props.embedded ? "p-2" : undefined}>
      <QuoteSteps key={restored ? "restored" : "fresh"} {...props} initial={restored ?? BLANK} />
    </div>
  );
}

function QuoteSteps({ config, embedded, src, utm, initial }: Props & { initial: QuoteDraft }) {
  const { business, services } = config;
  const slug = business.slug;
  const [draft, setDraft] = useState<QuoteDraft>(initial);
  const [step, setStep] = useState<Step>(1);
  const [choosing, setChoosing] = useState(!initial.serviceKey && !initial.other);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [phase, setPhase] = useState<"idle" | "photos" | "sending">("idle");
  const [embedLink, setEmbedLink] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const honeypotRef = useRef<HTMLInputElement>(null);
  const draftKey = useRef(initial.draftKey);
  const started = useRef(initial.started);
  const stepChanged = useRef(false);

  const service = draft.other ? null : (services.find((s) => s.key === draft.serviceKey) ?? null);
  const owner = business.ownerName || business.name;

  const uploads = usePhotoUploads({
    max: MAX_PHOTOS,
    initial: initial.photos,
    upload: (file, onProgress) => {
      const form = new FormData();
      form.set("slug", slug);
      form.set("draftKey", draftKey.current);
      form.set("file", file);
      return uploadWithProgress("/api/public/uploads", form, onProgress);
    },
    onUploaded: () => sendEvent(slug, "photo_upload", { src, meta: { stage: "form" } }),
  });
  const pendingRef = useRef(uploads.pending);
  useEffect(() => {
    pendingRef.current = uploads.pending;
  });

  // A fresh form gets its random draft key and start time on the client only.
  useEffect(() => {
    if (draft.draftKey) return;
    const fresh = emptyDraft();
    draftKey.current = fresh.draftKey;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraft((d) => ({
      ...d,
      draftKey: fresh.draftKey,
      openedAt: fresh.openedAt,
    }));
  }, [draft.draftKey]);

  const uploadedIds = uploads.uploaded.map((p) => p.id).join(",");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraft((d) => (d.photos.map((p) => p.id).join(",") === uploadedIds ? d : { ...d, photos: uploads.uploaded }));
    // Only the set of finished uploads matters, not the array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploadedIds]);

  useEffect(() => {
    if (draft.draftKey && draft.started) saveDraft(slug, draft);
  }, [slug, draft]);

  const update = useCallback(
    (patch: Partial<QuoteDraft>, fields: string[] = []) => {
      setDraft((d) => ({ ...d, ...patch, started: true }));
      if (!started.current) {
        started.current = true;
        sendEvent(slug, "form_start", { src });
      }
      if (fields.length) {
        setErrors((e) => {
          if (!fields.some((f) => f in e)) return e;
          const next = { ...e };
          for (const f of fields) delete next[f];
          return next;
        });
      }
    },
    [slug, src],
  );

  const firstInvalidStep = useCallback(
    (upTo: Step): Step | null => {
      for (const s of [1, 2] as const) {
        if (s >= upTo) break;
        if (
          Object.keys(
            validateStep(s, draft, service, {
              requirePhone: config.requirePhone,
            }),
          ).length
        )
          return s;
      }
      return null;
    },
    [draft, service, config.requirePhone],
  );

  const showStep = useCallback(
    (next: Step, mode: "push" | "replace" | "none") => {
      stepChanged.current = true;
      setStep(next);
      setFormError(null);
      // Inside a contractor's iframe the steps must not add entries to their page's history.
      if (mode === "none" || embedded) return;
      const url = new URL(window.location.href);
      if (next === 1) url.searchParams.delete("step");
      else url.searchParams.set("step", String(next));
      if (mode === "push") window.history.pushState(null, "", url);
      else window.history.replaceState(null, "", url);
    },
    [embedded],
  );

  // Each step is a history entry, so the phone's back button goes back one step instead of leaving the page.
  const pushed = useRef(0);
  useEffect(() => {
    const onPop = () => {
      const n = Number(new URLSearchParams(window.location.search).get("step"));
      const wanted: Step = n === 2 || n === 3 ? n : 1;
      pushed.current = Math.max(0, pushed.current + (wanted < step ? -1 : 1));
      const blocked = firstInvalidStep(wanted);
      if ((blocked ?? wanted) !== step) showStep(blocked ?? wanted, blocked ? "replace" : "none");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [firstInvalidStep, showStep, step]);

  // On load, a reload on step 2 or 3 returns there when the earlier steps are complete.
  const restoredStep = useRef(false);
  useEffect(() => {
    if (restoredStep.current || !draft.draftKey || embedded) return;
    restoredStep.current = true;
    const n = Number(new URLSearchParams(window.location.search).get("step"));
    if (n !== 2 && n !== 3) return;
    const blocked = firstInvalidStep(n);
    // The step lives in the URL, which only the client can read after a reload.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    showStep(blocked ?? n, "replace");
  }, [draft.draftKey, embedded, firstInvalidStep, showStep]);

  useEffect(() => {
    if (!stepChanged.current) return;
    stepChanged.current = false;
    const heading = headingRef.current;
    if (!heading) return;
    heading.focus({ preventScroll: true });
    const top = (formRef.current ?? heading).getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight * 0.5)
      (formRef.current ?? heading).scrollIntoView({
        block: "start",
        behavior: "smooth",
      });
  }, [step]);

  const focusField = (field: string) => {
    window.requestAnimationFrame(() => {
      const holder = formRef.current?.querySelector<HTMLElement>(`[data-field="${CSS.escape(field)}"]`);
      const control = holder?.querySelector<HTMLElement>("input:not([type=hidden]), textarea, select, button") ?? holder;
      control?.focus({ preventScroll: true });
      holder?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  };

  const showErrors = (found: Record<string, string>) => {
    setErrors(found);
    const fields = Object.keys(found);
    const target = fields.map(stepOfField).sort()[0] ?? step;
    if (target !== step) showStep(target, "replace");
    const first = fields.find((f) => stepOfField(f) === target);
    if (first) focusField(first);
  };

  async function waitForUploads(): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (pendingRef.current && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
  }

  async function submit() {
    setFormError(null);
    if (pendingRef.current) {
      setPhase("photos");
      await waitForUploads();
    }
    setPhase("sending");
    const body = toSubmission(draft, service, {
      slug,
      consentText: config.consentText,
      src,
      utm,
      photoIds: uploads.uploaded.map((p) => p.id),
      visitorId: visitorId(),
      referrer: document.referrer,
      honeypot: honeypotRef.current?.value ?? "",
    });
    try {
      const result = await api<LeadSubmissionResult>("/api/public/leads", {
        body,
      });
      clearDraft(slug);
      const url = new URL(result.estimatePath, window.location.origin).toString();
      if (embedded) {
        setEmbedLink(url);
        setPhase("idle");
        try {
          window.top?.location.assign(url);
        } catch {
          // Browsers may refuse to navigate the contractor's page from the frame; the link below covers that.
        }
        return;
      }
      window.location.assign(url);
    } catch (err) {
      setPhase("idle");
      if (err instanceof ApiError && Object.keys(err.fields).length) {
        showErrors(err.fields);
        const known = Object.keys(err.fields).every((f) => formRef.current?.querySelector(`[data-field="${CSS.escape(f)}"]`));
        if (!known) setFormError(err.message);
      } else {
        setFormError(errorText(err));
      }
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (phase !== "idle") return;
    const found = validateStep(step, draft, service, {
      requirePhone: config.requirePhone,
    });
    if (Object.keys(found).length) {
      showErrors(found);
      return;
    }
    setErrors({});
    sendEvent(slug, "form_step", { src, meta: { step } });
    if (step < 3) {
      if (!embedded) pushed.current += 1;
      showStep((step + 1) as Step, "push");
    } else void submit();
  }

  // On the last field the on-screen keyboard tends to hide the submit button. Once it has opened, bring the button
  // up into view as well, as far as the field being typed in stays on screen.
  function onFocus(event: FocusEvent<HTMLFormElement>) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.enterKeyHint !== "done") return;
    window.setTimeout(() => {
      const button = formRef.current?.querySelector<HTMLElement>("button[type=submit]");
      if (!button || document.activeElement !== target) return;
      const visible = window.visualViewport?.height ?? window.innerHeight;
      const bottom = button.getBoundingClientRect().bottom + 8;
      const top = (target.labels?.[0] ?? target).getBoundingClientRect().top;
      // Never scroll the field itself out of view: on a short screen the top of the button is enough to tap.
      const by = Math.min(bottom - visible, top - 8);
      if (by > 0) window.scrollBy({ top: by, behavior: "smooth" });
    }, 350);
  }

  // Enter on a field marked "next" moves to the following field instead of submitting the step early.
  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    const target = event.target as HTMLElement;
    if (event.key !== "Enter" || !(target instanceof HTMLInputElement) || target.enterKeyHint !== "next") return;
    const controls = Array.from(formRef.current?.querySelectorAll<HTMLElement>("input:not([type=hidden]):not([tabindex='-1']), textarea, button[type=submit]") ?? []);
    const next = controls[controls.indexOf(target) + 1];
    if (next && !(next instanceof HTMLButtonElement)) {
      event.preventDefault();
      next.focus();
    }
  }

  const back = () => {
    if (step === 1) return;
    // Going back through history keeps the browser's back button and ours in step; a restored step has no entry to go back to.
    if (!embedded && pushed.current > 0) window.history.back();
    else showStep((step - 1) as Step, "replace");
  };

  if (embedLink) {
    return (
      <div className="rounded-(--radius-card) border border-line bg-surface p-6 text-center shadow-card" role="status">
        <h2 className="text-xl font-extrabold tracking-tight text-ink">Your request is in</h2>
        <p className="mt-1.5 text-[15px] text-muted">See your price range and pick a time on the next page. We also emailed you a copy.</p>
        <a
          href={embedLink}
          target="_top"
          className="mt-5 inline-flex h-12 items-center justify-center gap-2 rounded-(--radius-control) bg-(--brand) px-6 font-semibold text-(--on-brand) hover:bg-(--brand-strong)"
        >
          Open my estimate
          <ArrowRight className="size-4" aria-hidden="true" />
        </a>
      </div>
    );
  }

  const urgentPhone = (business.emergencyService || service?.urgent) && telHref(business.phone) ? business.phone : null;
  const busy = phase !== "idle";

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={onSubmit}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      aria-labelledby="quote-step-title"
      className="relative scroll-mt-4 rounded-(--radius-card) border border-line bg-surface shadow-card"
    >
      <div className="px-4 pt-4 sm:px-6 sm:pt-5">
        <div className={cn("flex items-center justify-between gap-3", step > 1 ? "h-11" : "h-6")}>
          <p className="text-sm font-semibold text-muted">Step {step} of 3</p>
          {step > 1 ? (
            <button type="button" onClick={back} disabled={busy} className="-mr-2 inline-flex h-11 items-center gap-1.5 rounded-lg px-2 text-[15px] font-semibold text-ink-2 hover:bg-sunken">
              <ArrowLeft className="size-4" aria-hidden="true" />
              Back
            </button>
          ) : null}
        </div>
        <h2 id="quote-step-title" ref={headingRef} tabIndex={-1} className="mt-1 text-xl font-extrabold tracking-tight text-ink outline-none sm:text-2xl">
          {STEP_TITLES[step]}
        </h2>
        {step === 3 ? <p className="mt-1 text-[15px] text-muted">Your estimate shows on the next screen, and we email you a copy.</p> : null}
      </div>

      <div className="space-y-6 px-4 pb-2 pt-5 sm:px-6">
        {step === 1 ? <StepNeed config={config} draft={draft} service={service} choosing={choosing} setChoosing={setChoosing} errors={errors} update={update} /> : null}

        {step === 2 ? (
          <>
            {urgentPhone ? <UrgentLine name={business.name} phone={urgentPhone} /> : null}
            <Field label="ZIP code" htmlFor="postalCode" error={errors.postalCode} hint="Where the work is." className="max-w-56">
              <div data-field="postalCode">
                <Input
                  id="postalCode"
                  name="postal-code"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="postal-code"
                  enterKeyHint="next"
                  maxLength={5}
                  value={draft.postalCode}
                  onChange={(e) =>
                    update(
                      {
                        postalCode: e.target.value.replace(/\D/g, "").slice(0, 5),
                      },
                      ["postalCode"],
                    )
                  }
                  invalid={Boolean(errors.postalCode)}
                  className="tabular text-lg tracking-wider"
                />
              </div>
            </Field>
            <div data-field="timing">
              <ChoiceGroup
                name="timing"
                legend="When would you like it done?"
                optional
                columns={2}
                options={TIMING_ORDER.map((t) => ({
                  value: t,
                  label: TIMING_LABELS[t],
                }))}
                value={draft.timing}
                onChange={(v) => update({ timing: v as LeadTiming }, ["timing"])}
                error={errors.timing}
              />
            </div>
            <div data-field="photoIds">
              <div className="mb-2.5 flex items-baseline justify-between gap-3">
                <p className="text-[15px] font-semibold text-ink">Photos of the area</p>
                <span className="text-xs font-medium text-faint">Optional</span>
              </div>
              <p className="-mt-1 mb-3 text-sm text-muted">Photos help {owner} price the job more closely. You can also add them later from your estimate.</p>
              <PhotoPicker uploads={uploads} max={MAX_PHOTOS} inputId="photos" afterRemovedHint="You can add more from your estimate once you send this request." />
              {errors.photoIds ? <p className="mt-2 text-sm font-medium text-danger">{errors.photoIds}</p> : null}
            </div>
            <Field
              label={draft.other ? "Describe the job" : "Anything else we should know?"}
              htmlFor="description"
              optional={!draft.other}
              error={errors.description}
              hint={draft.other ? "What needs doing, roughly how big, and anything unusual." : "Measurements, access, materials you have in mind."}
            >
              <div data-field="description">
                <Textarea
                  id="description"
                  name="description"
                  rows={4}
                  maxLength={3000}
                  value={draft.description}
                  onChange={(e) => update({ description: e.target.value }, ["description"])}
                  invalid={Boolean(errors.description)}
                />
              </div>
            </Field>
          </>
        ) : null}

        {step === 3 ? (
          <>
            <Field label="Your name" htmlFor="name" error={errors.name}>
              <div data-field="name">
                <Input
                  id="name"
                  name="name"
                  autoComplete="name"
                  autoCapitalize="words"
                  enterKeyHint="next"
                  maxLength={80}
                  value={draft.name}
                  onChange={(e) => update({ name: e.target.value }, ["name"])}
                  invalid={Boolean(errors.name)}
                />
              </div>
            </Field>
            <Field label="Email" htmlFor="email" error={errors.email} hint="Your estimate is sent here.">
              <div data-field="email">
                <Input
                  id="email"
                  name="email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  maxLength={160}
                  value={draft.email}
                  onChange={(e) => update({ email: e.target.value }, ["email"])}
                  invalid={Boolean(errors.email)}
                />
              </div>
            </Field>
            <Field
              label="Phone"
              htmlFor="phone"
              optional={!config.requirePhone}
              error={errors.phone}
              hint={config.requirePhone ? `So ${owner} can reach you about this request.` : `Only used by ${business.name} about this request.`}
            >
              <div data-field="phone">
                <Input
                  id="phone"
                  name="tel"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  enterKeyHint="done"
                  maxLength={32}
                  value={draft.phone}
                  onChange={(e) => update({ phone: e.target.value }, ["phone"])}
                  invalid={Boolean(errors.phone)}
                />
              </div>
            </Field>
          </>
        ) : null}

        {/* Honeypot: off-screen, out of the tab order and hidden from assistive tech; people never fill it. */}
        <div aria-hidden="true" className="pointer-events-none absolute -left-[10000px] top-auto size-px overflow-hidden">
          <label htmlFor="website">Website</label>
          <input ref={honeypotRef} id="website" name="website" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
        </div>

        {formError ? <Notice tone="danger">{formError}</Notice> : null}
      </div>

      {/* While the service list is open a tap on a service is the next step, so there is no button to look for. */}
      {step === 1 && (choosing || (!service && !draft.other)) ? (
        <div className="h-4" />
      ) : (
        // In the page flow, right under the last field: a bar pinned to the bottom of the screen sits on top of the
        // on-screen keyboard on Android and covers the very field being typed in.
        <div className="px-4 pb-4 pt-1 sm:px-6 sm:pb-5">
          {step === 3 ? <p className="mb-3 text-[13px] leading-relaxed text-muted">{config.consentText}</p> : null}
          <Button type="submit" size="lg" full loading={busy} aria-describedby={busy ? "quote-progress" : undefined}>
            {step === 3 ? "Get my estimate" : "Continue"}
            {!busy && step < 3 ? <ArrowRight className="size-5" aria-hidden="true" /> : null}
          </Button>
          <p id="quote-progress" aria-live="polite" className={cn("text-center text-sm text-muted", busy && "mt-2")}>
            {phase === "photos" ? "Finishing your photo uploads…" : phase === "sending" ? "Sending your request…" : ""}
          </p>
        </div>
      )}
    </form>
  );
}

function UrgentLine({ name, phone }: { name: string; phone: string }) {
  return (
    <a href={telHref(phone) ?? undefined} className="flex min-h-12 items-center gap-3 rounded-(--radius-control) bg-(--brand-soft) px-4 py-2.5 text-[15px] text-ink">
      <Phone className="size-5 shrink-0 text-(--brand-ink)" aria-hidden="true" />
      <span>
        Urgent? Call {name} at <span className="font-bold whitespace-nowrap text-(--brand-ink) underline underline-offset-2">{formatPhone(phone)}</span>
      </span>
    </a>
  );
}

interface StepNeedProps {
  config: QuoteFormConfig;
  draft: QuoteDraft;
  service: PublicService | null;
  choosing: boolean;
  setChoosing: (value: boolean) => void;
  errors: Record<string, string>;
  update: (patch: Partial<QuoteDraft>, fields?: string[]) => void;
}

/**
 * Moves focus into the view that replaced the one holding it. The tapped
 * button is gone, and without this keyboard and screen reader users would be
 * left at the top of the page.
 */
function focusAfterSwitch(selector: string): void {
  window.requestAnimationFrame(() => {
    const target = document.querySelector<HTMLElement>(selector) ?? document.querySelector<HTMLElement>("#quote-step-title");
    target?.focus({ preventScroll: true });
  });
}

function StepNeed({ config, draft, service, choosing, setChoosing, errors, update }: StepNeedProps) {
  const pick = (key: string | null) => {
    update(
      key
        ? {
            serviceKey: key,
            other: false,
            answers: draft.serviceKey === key ? draft.answers : {},
          }
        : { serviceKey: null, other: true },
      ["serviceKey", "customService"],
    );
    setChoosing(false);
    // The summary, not the first field: focusing a text box would pop up the keyboard on a phone.
    focusAfterSwitch("#quote-project");
  };
  const change = () => {
    setChoosing(true);
    focusAfterSwitch('form [data-field="serviceKey"] button[aria-pressed="true"], form [data-field="serviceKey"] button');
  };

  if (choosing || (!service && !draft.other)) {
    return (
      <div data-field="serviceKey">
        {errors.serviceKey ? (
          <p role="alert" className="mb-3 text-sm font-medium text-danger">
            {errors.serviceKey}
          </p>
        ) : null}
        <ul className="space-y-2.5">
          {config.services.map((s) => (
            <li key={s.key}>
              <ServiceButton title={s.name} description={s.description} selected={s.key === draft.serviceKey && !draft.other} onClick={() => pick(s.key)} />
            </li>
          ))}
          <li>
            <ServiceButton title="Something else" description="Describe the job in your own words." selected={draft.other} onClick={() => pick(null)} />
          </li>
        </ul>
      </div>
    );
  }

  return (
    <>
      <div id="quote-project" tabIndex={-1} className="flex items-center justify-between gap-3 rounded-(--radius-control) bg-sunken px-4 py-3 outline-none">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Your project</p>
          <p className="text-[15px] leading-snug font-bold text-ink">{draft.other ? "Something else" : service?.name}</p>
        </div>
        <button type="button" onClick={change} className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-(--brand-ink) hover:bg-surface">
          <Pencil className="size-4" aria-hidden="true" />
          Change
        </button>
      </div>

      {draft.other ? (
        <Field label="What do you need done?" htmlFor="customService" error={errors.customService} hint="A few words, like “deck repair” or “new porch railing”.">
          <div data-field="customService">
            <Input
              id="customService"
              name="customService"
              autoComplete="off"
              enterKeyHint="next"
              maxLength={80}
              value={draft.customService}
              onChange={(e) => update({ customService: e.target.value }, ["customService"])}
              invalid={Boolean(errors.customService)}
            />
          </div>
        </Field>
      ) : null}

      {service?.questions.map((question) => (
        <Question
          key={question.key}
          question={question}
          value={draft.answers[question.key] ?? ""}
          error={errors[`answers.${question.key}`] ?? null}
          onChange={(value) => update({ answers: { ...draft.answers, [question.key]: value } }, [`answers.${question.key}`])}
        />
      ))}
    </>
  );
}

function ServiceButton({ title, description, selected, onClick }: { title: string; description: string; selected: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={cn(
        "flex min-h-16 w-full items-center gap-3 rounded-(--radius-control) border bg-surface px-4 py-3 text-left transition-[border-color,background-color] duration-150 hover:border-ink/40",
        selected ? "border-(--brand-ink) bg-(--brand-soft)" : "border-line-strong",
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-base font-semibold text-ink">{title}</span>
        {description ? <span className="mt-0.5 line-clamp-2 block text-sm text-muted">{description}</span> : null}
      </span>
      <ChevronRight className="size-5 shrink-0 text-faint" aria-hidden="true" />
    </button>
  );
}

function Question({ question, value, error, onChange }: { question: ServiceQuestion; value: string; error: string | null; onChange: (value: string) => void }) {
  const field = `answers.${question.key}`;
  const id = `q-${question.key}`;
  const optional = !question.required;
  let control: ReactNode;

  if (question.type === "select") {
    control = (
      <ChoiceGroup
        name={id}
        legend={question.label}
        optional={optional}
        options={question.options.map((o) => ({
          value: o.value,
          label: o.label,
        }))}
        value={value || null}
        onChange={onChange}
        error={error}
      />
    );
  } else if (question.type === "boolean") {
    control = (
      <ChoiceGroup
        name={id}
        legend={question.label}
        optional={optional}
        columns={2}
        options={[
          { value: "yes", label: "Yes" },
          { value: "no", label: "No" },
        ]}
        value={value || null}
        onChange={onChange}
        error={error}
      />
    );
  } else if (question.type === "number") {
    const range = question.min !== undefined && question.max !== undefined ? `${question.min.toLocaleString("en-US")} to ${question.max.toLocaleString("en-US")}` : null;
    control = (
      <Field label={question.label} htmlFor={id} optional={optional} error={error} hint={question.help ?? (range ? `Enter ${range}.` : undefined)}>
        {/* The unit sits beside the box, not inside it, so a long unit ("outlets or switches") never covers the number. */}
        <div className="flex items-center gap-3">
          <Input
            id={id}
            name={id}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            enterKeyHint="next"
            maxLength={9}
            value={value}
            // Whole numbers only: the phone's number pad has no decimal point, and counts and rough sizes need none.
            onChange={(e) => onChange(e.target.value.replace(/[^\d,]/g, ""))}
            invalid={Boolean(error)}
            className="tabular max-w-40 text-lg"
          />
          {question.unit ? <span className="min-w-0 text-[15px] text-muted">{question.unit}</span> : null}
        </div>
      </Field>
    );
  } else {
    control = (
      <Field label={question.label} htmlFor={id} optional={optional} error={error} hint={question.help}>
        <Input id={id} name={id} autoComplete="off" enterKeyHint="next" maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} invalid={Boolean(error)} />
      </Field>
    );
  }

  return (
    <div data-field={field}>
      {control}
      {question.help && (question.type === "select" || question.type === "boolean") ? <p className="mt-2 text-sm text-muted">{question.help}</p> : null}
    </div>
  );
}
