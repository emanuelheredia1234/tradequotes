"use client";

import { ArrowLeft, Copy, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import { SaveBar } from "@/components/settings/save-bar";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Switch, Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { ApiError, api, errorText } from "@/lib/client/api";
import { MAX_QUESTIONS, QUESTION_KINDS, SERVICE_UNITS, isSizedUnit, parseDollars, unitInfo, type PriceBookService } from "@/lib/dto/price-book";
import { plural } from "@/lib/format";
import type { BookingKind, ServiceUnit } from "@/lib/types";
import { blankDraft, newQuestion, setsSize, toDraft, toFields, type QuestionDraft, type ServiceDraft } from "./draft";
import { MoneyInput } from "./money-input";
import { KIND_ICONS, QuestionEditor } from "./question-editor";
import { TryIt } from "./try-it";

interface Props {
  /** Null for a new service. */
  service: PriceBookService | null;
}

/** Saved state compared for "unsaved changes": the fields as they would be sent, plus the switch. */
const snapshot = (draft: ServiceDraft, active: boolean) => JSON.stringify({ ...toFields(draft), active });

const BOOKING_MODES: { value: BookingKind; label: string }[] = [
  { value: "visit", label: "An estimate visit" },
  { value: "job", label: "The job itself" },
];

export function ServiceEditor({ service }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [draft, setDraft] = useState<ServiceDraft>(() => (service ? toDraft(service) : blankDraft()));
  const [active, setActive] = useState(service?.active ?? true);
  const [saved, setSaved] = useState(() => snapshot(service ? toDraft(service) : blankDraft(), service?.active ?? true));
  const [current, setCurrent] = useState(service);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState<"copy" | "delete" | null>(null);
  // A short list starts unfolded; a long one folded, so the page is not thousands of pixels of choices on a phone.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set(draft.questions.length <= 2 ? draft.questions.map((q) => q.uid) : []));

  const apiFields = useMemo(() => toFields(draft), [draft]);
  // A new service counts as changed once something is typed, so an untouched form neither nags nor blocks leaving.
  const dirty = snapshot(draft, active) !== saved;
  const err = (path: string) => fields[path] ?? null;
  const set = (patch: Partial<ServiceDraft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    const touched = Object.keys(patch).flatMap((k) => (k === "low" ? ["priceLowCents"] : k === "high" ? ["priceHighCents"] : k === "minCharge" ? ["minChargeCents"] : [k]));
    setFields((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !touched.some((t) => key === t || key.startsWith(`${t}.`)))));
  };
  const setQuestions = (questions: QuestionDraft[]) => setDraft((d) => ({ ...d, questions }));
  const sized = isSizedUnit(draft.unit);
  const noun = unitInfo(draft.unit).quantityNoun;
  const sizeOwner = draft.questions.findIndex(setsSize);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    setFields({});
    try {
      if (!service) {
        const result = await api<{ service: PriceBookService }>("/api/app/services", { method: "POST", body: { source: "blank", service: apiFields } });
        toast.success("Service added");
        setSaved(snapshot(draft, active));
        router.replace(`/app/settings/services/${result.service.id}`);
        return;
      }
      const result = await api<{ service: PriceBookService }>(`/api/app/services/${service.id}`, {
        method: "PATCH",
        body: { ...apiFields, active, ifVersion: (current ?? service).version },
      });
      // Show what was stored: new questions and choices now carry their permanent keys.
      // Questions keep their editing ids, so open questions stay open and Try it keeps its answers.
      const stored = toDraft(result.service);
      const next = { ...stored, questions: stored.questions.map((q, i) => ({ ...q, uid: draft.questions[i]?.uid ?? q.uid })) };
      setDraft(next);
      setActive(result.service.active);
      setSaved(snapshot(next, result.service.active));
      setCurrent(result.service);
      toast.success("Saved. New estimates use these numbers.");
      router.refresh();
    } catch (e) {
      const messages = e instanceof ApiError ? e.fields : {};
      setFields(Object.fromEntries(Object.entries(messages).map(([k, v]) => [k.replace(/^service\.?/, ""), v])));
      setError(Object.keys(messages).length ? "Not saved yet. Check the fields marked below." : errorText(e));
    } finally {
      setPending(false);
    }
  }

  async function duplicate() {
    if (!service) return;
    setBusy("copy");
    try {
      const result = await api<{ service: PriceBookService }>("/api/app/services", { method: "POST", body: { source: "copy", id: service.id } });
      toast.success("Copy made. It stays hidden from customers until you switch it on.");
      router.push(`/app/settings/services/${result.service.id}`);
    } catch (e) {
      toast.error(errorText(e));
      setBusy(null);
    }
  }

  async function remove() {
    if (!service) return;
    setBusy("delete");
    try {
      const result = await api<{ outcome: "deleted" | "switched_off" }>(`/api/app/services/${service.id}`, { method: "DELETE" });
      toast.success(result.outcome === "deleted" ? `${service.name} deleted` : `${service.name} switched off`);
      setSaved(snapshot(draft, active));
      router.push("/app/settings/services");
      router.refresh();
    } catch (e) {
      toast.error(errorText(e));
      setBusy(null);
      setConfirmDelete(false);
    }
  }

  const requestCount = current?.requestCount ?? 0;

  return (
    <form onSubmit={onSubmit} noValidate>
      <div className="mb-4">
        <Link href="/app/settings/services" className="-ml-2 inline-flex h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-ink-2 hover:bg-sunken">
          <ArrowLeft className="size-4" aria-hidden="true" />
          All services
        </Link>
      </div>
      <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="min-w-0 text-xl font-bold tracking-tight text-ink">{service ? draft.name.trim() || service.name : draft.name.trim() || "New service"}</h2>
        {service && !active ? <Badge>Hidden from customers</Badge> : null}
      </div>

      {error ? (
        <Notice tone="danger" className="mb-6">
          {error}
        </Notice>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="What customers see" description="The name and description appear on your quote form." />
            <CardBody className="space-y-5">
              {service ? (
                <Switch
                  id="active"
                  label="Offer this service on the quote form"
                  description={active ? "Customers can pick it and get an instant estimate." : "Hidden. Requests that already mention it keep their details."}
                  checked={active}
                  onChange={(e) => setActive(e.target.checked)}
                />
              ) : null}
              <Field label="Name" htmlFor="name" error={err("name")}>
                <Input id="name" value={draft.name} maxLength={60} required invalid={Boolean(err("name"))} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label="Description" htmlFor="description" optional hint="One sentence on what the job covers." error={err("description")}>
                <Textarea id="description" rows={2} maxLength={280} value={draft.description} invalid={Boolean(err("description"))} onChange={(e) => set({ description: e.target.value })} />
              </Field>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Price" description="Instant estimates are calculated from these numbers. Use what you really charge." />
            <CardBody className="space-y-5">
              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="Priced" htmlFor="unit" error={err("unit")}>
                  <Select
                    id="unit"
                    value={draft.unit}
                    onChange={(e) => {
                      const unit = e.target.value as ServiceUnit;
                      const wasDefaultLabel = SERVICE_UNITS.some((u) => u.unitLabel === draft.unitLabel.trim());
                      set({ unit, ...(wasDefaultLabel || !draft.unitLabel.trim() ? { unitLabel: unitInfo(unit).unitLabel } : {}) });
                    }}
                  >
                    {SERVICE_UNITS.map((u) => (
                      <option key={u.value} value={u.value}>
                        {u.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Shown to customers as" htmlFor="unit-label" hint="For example per sq ft, or per project." error={err("unitLabel")}>
                  <Input id="unit-label" value={draft.unitLabel} maxLength={24} invalid={Boolean(err("unitLabel"))} onChange={(e) => set({ unitLabel: e.target.value })} />
                </Field>
              </div>

              <fieldset>
                <legend className="mb-1.5 text-sm font-semibold text-ink">Your price range {draft.unitLabel.trim() ? draft.unitLabel.trim() : ""}</legend>
                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 sm:max-w-md">
                  <div>
                    <label htmlFor="low" className="sr-only">
                      Low price
                    </label>
                    <MoneyInput id="low" cents={parseDollars(draft.low)} invalid={Boolean(err("priceLowCents"))} onCents={(_, text) => set({ low: text })} />
                  </div>
                  <span className="text-sm text-muted">to</span>
                  <div>
                    <label htmlFor="high" className="sr-only">
                      High price
                    </label>
                    <MoneyInput id="high" cents={parseDollars(draft.high)} invalid={Boolean(err("priceHighCents"))} onCents={(_, text) => set({ high: text })} />
                  </div>
                </div>
                {err("priceLowCents") ?? err("priceHighCents") ? (
                  <p role="alert" className="mt-1.5 text-sm font-medium text-danger">
                    {err("priceLowCents") ?? err("priceHighCents")}
                  </p>
                ) : (
                  <p className="mt-1.5 text-sm text-muted">
                    Customers see the low end first, so make it a price you would really charge.{" "}
                    <a href="#try-it" className="font-semibold text-ink-2 underline underline-offset-2 lg:hidden">
                      Try your prices
                    </a>
                  </p>
                )}
              </fieldset>

              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="Minimum charge" htmlFor="min-charge" hint="No estimate goes below this, however small the job." error={err("minChargeCents")}>
                  <MoneyInput id="min-charge" cents={parseDollars(draft.minCharge)} invalid={Boolean(err("minChargeCents"))} onCents={(_, text) => set({ minCharge: text })} />
                </Field>
                {sized ? (
                  <Field label={`Typical size, in ${noun}`} htmlFor="default-qty" hint="Used when a customer does not say how big the job is." error={err("defaultQty")}>
                    <Input id="default-qty" inputMode="decimal" className="tabular" value={draft.defaultQty} invalid={Boolean(err("defaultQty"))} onChange={(e) => set({ defaultQty: e.target.value })} />
                  </Field>
                ) : null}
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Booking and timing" />
            <CardBody className="space-y-5">
              <div className="space-y-2">
                <p className="text-sm font-semibold text-ink" aria-hidden="true">
                  After the estimate, customers book
                </p>
                <Segmented label="After the estimate, customers book" options={BOOKING_MODES} value={draft.bookingMode} onChange={(bookingMode) => set({ bookingMode })} />
                <p className="text-sm text-muted">
                  {draft.bookingMode === "visit" ? "You visit, measure and confirm the price before any work starts." : "For small fixed-price work: the customer books the job straight away."}
                </p>
              </div>
              <Field label="How long jobs take" htmlFor="duration" optional hint="Shown on the estimate, for example 2 to 3 days." error={err("durationHint")}>
                <Input id="duration" value={draft.durationHint} maxLength={40} invalid={Boolean(err("durationHint"))} onChange={(e) => set({ durationHint: e.target.value })} />
              </Field>
              <Switch
                id="urgent"
                label="Urgent work"
                description="Customers who ask for this as soon as possible are flagged as urgent, so you see them first."
                checked={draft.urgent}
                onChange={(e) => set({ urgent: e.target.checked })}
              />
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Questions on the quote form" description="Each answer can change the price. Keep it to the few that matter most." />
            <CardBody className="space-y-4">
              {err("questions") ? (
                <p role="alert" className="text-sm font-medium text-danger">
                  {err("questions")}
                </p>
              ) : null}
              {draft.questions.length ? (
                <ol className="space-y-4">
                  {draft.questions.map((q, i) => (
                    <QuestionEditor
                      key={q.uid}
                      index={i}
                      count={draft.questions.length}
                      question={q}
                      sizeTaken={sizeOwner !== -1 && sizeOwner !== i}
                      quantityNoun={noun}
                      error={err}
                      // A question with a problem is always shown open, so every error is visible.
                      open={unfolded.has(q.uid) || Object.keys(fields).some((key) => key === `questions.${i}` || key.startsWith(`questions.${i}.`))}
                      onToggle={() =>
                        setUnfolded((all) => {
                          const next = new Set(all);
                          if (next.has(q.uid)) next.delete(q.uid);
                          else next.add(q.uid);
                          return next;
                        })
                      }
                      onChange={(next) => {
                        setQuestions(draft.questions.map((x, k) => (k === i ? next : x)));
                        setFields((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !key.startsWith(`questions.${i}`))));
                      }}
                      onMove={(delta) => {
                        const list = [...draft.questions];
                        [list[i], list[i + delta]] = [list[i + delta], list[i]];
                        setQuestions(list);
                        setFields({});
                      }}
                      onRemove={() => {
                        setQuestions(draft.questions.filter((_, k) => k !== i));
                        setFields({});
                      }}
                    />
                  ))}
                </ol>
              ) : (
                <p className="rounded-(--radius-control) bg-paper px-4 py-3.5 text-sm text-muted">
                  No questions yet, so every customer gets the same range. Add a question about size or finish to make the estimate fit the job.
                </p>
              )}
              {draft.questions.length < MAX_QUESTIONS ? (
                <div>
                  <p className="mb-2 text-sm font-semibold text-ink">Add a question</p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {QUESTION_KINDS.map((k) => {
                      const Icon = KIND_ICONS[k.type];
                      return (
                        <button
                          key={k.type}
                          type="button"
                          onClick={() => {
                            const added = newQuestion(k.type);
                            setQuestions([...draft.questions, added]);
                            setUnfolded((all) => new Set([...all, added.uid]));
                          }}
                          className="flex min-h-14 flex-col items-start justify-center rounded-(--radius-control) border border-line-strong bg-surface px-3 py-2 text-left hover:border-ink/40 hover:bg-sunken"
                        >
                          <span className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                            <Icon className="size-4 text-muted" aria-hidden="true" />
                            {k.label}
                          </span>
                          <span className="text-xs text-muted">{k.hint}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-muted">That is the most questions a service can ask.</p>
              )}
            </CardBody>
          </Card>

          {service ? (
            <Card>
              <CardHeader title="More" />
              <CardBody className="flex flex-wrap gap-3">
                <Button variant="secondary" onClick={duplicate} loading={busy === "copy"} disabled={dirty || busy !== null} icon={<Copy className="size-4" aria-hidden="true" />}>
                  Duplicate
                </Button>
                <Button variant="secondary" className="text-danger" onClick={() => setConfirmDelete(true)} disabled={busy !== null} icon={<Trash2 className="size-4" aria-hidden="true" />}>
                  Delete
                </Button>
                {dirty ? <p className="w-full text-sm text-muted">Save or undo your changes before making a copy.</p> : null}
              </CardBody>
            </Card>
          ) : null}
        </div>

        <div id="try-it" className="scroll-mt-20 lg:sticky lg:top-6">
          <TryIt fields={apiFields} questions={draft.questions} />
        </div>
      </div>

      <SaveBar
        dirty={dirty}
        pending={pending}
        error={error}
        onReset={
          service
            ? () => {
                setDraft(toDraft(current ?? service));
                setActive((current ?? service).active);
                setFields({});
                setError(null);
              }
            : undefined
        }
      />

      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={requestCount ? `Switch off ${service?.name}?` : `Delete ${service?.name}?`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
              Keep it
            </Button>
            <Button variant="danger" onClick={remove} loading={busy === "delete"}>
              {requestCount ? "Switch off" : "Delete"}
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-ink-2">
          {requestCount
            ? `${plural(requestCount, "quote request")} ${requestCount === 1 ? "refers" : "refer"} to this service, so it cannot be deleted. It will be switched off instead: customers no longer see it, and those requests keep their details.`
            : "Customers will no longer see it on your quote form. This cannot be undone, but you can add it again from your trade's list."}
        </p>
      </Dialog>
    </form>
  );
}
