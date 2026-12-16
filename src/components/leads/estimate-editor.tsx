"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { useApiForm } from "@/components/ui/use-api-form";
import { ESTIMATE_LIMITS, lineCents, type EstimateInput, type EstimateLineInput, type LeadEstimate } from "@/lib/dto/leads";
import { formatRange, roundRange } from "@/lib/format";

interface Line {
  /** Stable key for React; the server id when the line already existed. */
  key: string;
  id?: string;
  name: string;
  description: string;
  quantity: string;
  unitLabel: string;
  low: string;
  high: string;
}

let nextKey = 0;
const newKey = () => `new-${++nextKey}`;

/** Dollars as typed into a field: "1234.5" for 123450 cents, no thousands separators. */
const dollars = (cents: number) => String(Math.round(cents) / 100);

function linesFrom(estimate: LeadEstimate | null): Line[] {
  const items = estimate?.lineItems ?? [];
  if (!items.length) return [{ key: newKey(), name: "", description: "", quantity: "1", unitLabel: "per job", low: "", high: "" }];
  return items.map((item) => ({
    key: item.id,
    id: item.id,
    name: item.name,
    description: item.description,
    quantity: String(item.quantity),
    unitLabel: item.unitLabel,
    low: dollars(item.unitLowCents),
    high: dollars(item.unitHighCents),
  }));
}

/** Empty or unreadable numbers go to the server as null, which answers with a message for that field. */
const toNumber = (value: string): number | null => {
  const cleaned = value.replace(/[$,\s]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
};

const toList = (value: string) =>
  value
    .split("\n")
    .map((line) => line.replace(/^[-•*]\s*/, "").trim())
    .filter(Boolean);

type Nullable<T, K extends keyof T> = Omit<T, K> & { [P in K]: T[P] | null };

/** The editor's request: numbers the contractor left blank travel as null so the server can name the field. */
type EditorBody = Omit<EstimateInput, "lineItems"> & { lineItems: Nullable<EstimateLineInput, "quantity" | "unitLowDollars" | "unitHighDollars">[] };

interface Props {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  leadId: string;
  estimate: LeadEstimate | null;
  today: string;
  defaultValidUntil: string;
}

/** Remounted each time it opens, so it always starts from the estimate as it is now. */
export function EstimateEditor(props: Props) {
  return <Dialog open={props.open} onClose={props.onClose} title="Edit the estimate" description="Saving makes a new version. The customer sees nothing until you send it." size="lg">{props.open ? <EditorForm {...props} /> : null}</Dialog>;
}

function EditorForm({ onClose, onSaved, leadId, estimate, today, defaultValidUntil }: Props) {
  const [lines, setLines] = useState<Line[]>(() => linesFrom(estimate));
  // An automatic estimate without a price says the estimate is coming; kept, that line would reach the customer inside the estimate itself.
  const [summary, setSummary] = useState(estimate && (estimate.highCents > 0 || estimate.source === "manual") ? estimate.summary : "");
  const [included, setIncluded] = useState((estimate?.included ?? []).join("\n"));
  const [canChange, setCanChange] = useState((estimate?.canChange ?? []).join("\n"));
  const [assumptions, setAssumptions] = useState((estimate?.assumptions ?? []).join("\n"));
  const [timeline, setTimeline] = useState(estimate?.timeline ?? "");
  const [validUntil, setValidUntil] = useState(estimate?.validUntil && estimate.validUntil >= today ? estimate.validUntil : defaultValidUntil);

  const fieldNames = useMemo(() => {
    const names = ["lineItems", "summary", "included", "canChange", "assumptions", "timeline", "validUntil"];
    lines.forEach((_, i) => {
      for (const f of ["name", "description", "quantity", "unitLabel", "unitLowDollars", "unitHighDollars"]) names.push(`lineItems.${i}.${f}`);
    });
    return names;
  }, [lines]);
  const form = useApiForm(fieldNames);
  const formRef = useRef<HTMLFormElement>(null);
  const [showFirstError, setShowFirstError] = useState(0);
  // The server names line errors by position; remembering the order at submit keeps each message on its line after a move.
  const [submittedKeys, setSubmittedKeys] = useState<string[]>([]);

  // A preview only: the server recomputes every figure from the same formula when it saves.
  const preview = useMemo(() => {
    const perLine = lines.map((line) => {
      const quantity = toNumber(line.quantity);
      const lo = toNumber(line.low);
      const hi = toNumber(line.high);
      if (quantity === null || lo === null || hi === null || quantity <= 0 || lo < 0 || hi < lo) return null;
      return lineCents({ quantity, unitLowDollars: lo, unitHighDollars: hi });
    });
    const low = perLine.reduce((sum, c) => sum + (c?.totalLowCents ?? 0), 0);
    const high = perLine.reduce((sum, c) => sum + (c?.totalHighCents ?? 0), 0);
    const complete = perLine.every(Boolean);
    return { perLine, total: complete && high > 0 ? roundRange(low, high) : null };
  }, [lines]);

  const tiersWillGo = (estimate?.tiers.length ?? 0) > 0;
  const update = (key: string, patch: Partial<Line>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const move = (from: number, to: number) =>
    setLines((all) => {
      if (to < 0 || to >= all.length) return all;
      const next = [...all];
      const [line] = next.splice(from, 1);
      next.splice(to, 0, line);
      return next;
    });
  const atLimit = lines.length >= ESTIMATE_LIMITS.lineItems;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body: EditorBody = {
      lineItems: lines.map((l) => ({
        ...(l.id ? { id: l.id } : {}),
        name: l.name,
        description: l.description,
        quantity: toNumber(l.quantity),
        unitLabel: l.unitLabel,
        unitLowDollars: toNumber(l.low),
        unitHighDollars: toNumber(l.high),
      })),
      summary,
      included: toList(included),
      canChange: toList(canChange),
      assumptions: toList(assumptions),
      timeline,
      validUntil,
    };
    setSubmittedKeys(lines.map((l) => l.key));
    const saved = await form.submit(`/api/app/leads/${leadId}/estimate`, body);
    if (saved) onSaved();
    else setShowFirstError((n) => n + 1);
  }

  // The dialog scrolls; after a failed save, take the contractor to the first field that needs fixing.
  useEffect(() => {
    if (!showFirstError) return;
    const target = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]');
    target?.scrollIntoView({ block: "center" });
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) target.focus({ preventScroll: true });
  }, [showFirstError]);

  const err = (name: string) => form.fieldError(name);
  const lineErr = (key: string, field: keyof EstimateLineInput) => {
    const index = submittedKeys.indexOf(key);
    return index < 0 ? null : form.fieldError(`lineItems.${index}.${field}`);
  };

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="space-y-6">
      {form.error ? <Notice tone="danger">{form.error}</Notice> : null}

      <fieldset className="space-y-3">
        <legend className="text-base font-bold text-ink">Line items</legend>
        {err("lineItems") ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {err("lineItems")}
          </p>
        ) : null}
        <ol className="space-y-3">
          {lines.map((line, i) => {
            const id = (f: string) => `line-${line.key}-${f}`;
            const cents = preview.perLine[i];
            return (
              <li key={line.key} className="rounded-(--radius-control) border border-line bg-paper/60 p-3.5">
                <Field label={`Item ${i + 1}`} htmlFor={id("name")} error={lineErr(line.key, "name")}>
                  <Input id={id("name")} value={line.name} onChange={(e) => update(line.key, { name: e.target.value })} maxLength={ESTIMATE_LIMITS.name} placeholder="What the work is" invalid={Boolean(lineErr(line.key, "name"))} />
                </Field>
                <Field label="Description" optional htmlFor={id("description")} error={lineErr(line.key, "description")} className="mt-3">
                  <Input id={id("description")} value={line.description} onChange={(e) => update(line.key, { description: e.target.value })} maxLength={ESTIMATE_LIMITS.description} />
                </Field>
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Field label="Quantity" htmlFor={id("quantity")} error={lineErr(line.key, "quantity")}>
                    <Input id={id("quantity")} inputMode="decimal" value={line.quantity} onChange={(e) => update(line.key, { quantity: e.target.value })} invalid={Boolean(lineErr(line.key, "quantity"))} />
                  </Field>
                  <Field label="Unit" htmlFor={id("unit")} error={lineErr(line.key, "unitLabel")}>
                    <Input id={id("unit")} value={line.unitLabel} onChange={(e) => update(line.key, { unitLabel: e.target.value })} maxLength={ESTIMATE_LIMITS.unitLabel} placeholder="per sq ft" />
                  </Field>
                  <Field label="Low, per unit" htmlFor={id("low")} error={lineErr(line.key, "unitLowDollars")}>
                    <DollarInput id={id("low")} value={line.low} onChange={(low) => update(line.key, { low })} invalid={Boolean(lineErr(line.key, "unitLowDollars"))} />
                  </Field>
                  <Field label="High, per unit" htmlFor={id("high")} error={lineErr(line.key, "unitHighDollars")}>
                    <DollarInput id={id("high")} value={line.high} onChange={(high) => update(line.key, { high })} invalid={Boolean(lineErr(line.key, "unitHighDollars"))} />
                  </Field>
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <div className="-ml-2 flex">
                    <Button variant="ghost" className="size-11 px-0" aria-label={`Move item ${i + 1} up`} disabled={i === 0} onClick={() => move(i, i - 1)} icon={<ArrowUp className="size-4" aria-hidden="true" />} />
                    <Button
                      variant="ghost"
                      className="size-11 px-0"
                      aria-label={`Move item ${i + 1} down`}
                      disabled={i === lines.length - 1}
                      onClick={() => move(i, i + 1)}
                      icon={<ArrowDown className="size-4" aria-hidden="true" />}
                    />
                    <Button
                      variant="ghost"
                      className="size-11 px-0 text-danger"
                      aria-label={`Remove item ${i + 1}${line.name ? `, ${line.name}` : ""}`}
                      disabled={lines.length === 1}
                      onClick={() => setLines((all) => all.filter((l) => l.key !== line.key))}
                      icon={<Trash2 className="size-4" aria-hidden="true" />}
                    />
                  </div>
                  <p className="text-sm text-muted">
                    Line total: <span className="tabular font-semibold text-ink">{cents ? formatRange(cents.totalLowCents, cents.totalHighCents) : "–"}</span>
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
        <Button
          variant="secondary"
          disabled={atLimit}
          onClick={() => setLines((all) => [...all, { key: newKey(), name: "", description: "", quantity: "1", unitLabel: "per job", low: "", high: "" }])}
          icon={<Plus className="size-4" aria-hidden="true" />}
        >
          Add line item
        </Button>
        {atLimit ? <p className="text-sm text-muted">An estimate can have up to {ESTIMATE_LIMITS.lineItems} line items. Combine smaller items to make room.</p> : null}
        <div aria-live="polite" className="rounded-(--radius-control) bg-sunken px-4 py-3">
          <p className="text-sm text-muted">The customer sees</p>
          <p className="tabular text-xl font-extrabold text-ink">{preview.total ? formatRange(preview.total.lowCents, preview.total.highCents) : "Fill in every price to see the total"}</p>
          <p className="text-xs text-muted">Rounded to whole $50 or $100 so the range does not look more exact than it is.</p>
        </div>
        {tiersWillGo ? <p className="text-sm text-muted">The good, better and best options are removed if you change the line items, because they were priced from the old ones.</p> : null}
      </fieldset>

      <Field label="Message to the customer" optional htmlFor="est-summary" error={err("summary")} hint="A few friendly sentences about the job as you understand it.">
        <Textarea id="est-summary" value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={ESTIMATE_LIMITS.summary} rows={3} invalid={Boolean(err("summary"))} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Included" optional htmlFor="est-included" error={err("included")} hint="One item per line.">
          <Textarea id="est-included" value={included} onChange={(e) => setIncluded(e.target.value)} rows={4} invalid={Boolean(err("included"))} />
        </Field>
        <Field label="Can change the price" optional htmlFor="est-change" error={err("canChange")} hint="One item per line.">
          <Textarea id="est-change" value={canChange} onChange={(e) => setCanChange(e.target.value)} rows={4} invalid={Boolean(err("canChange"))} />
        </Field>
      </div>
      <Field label="Based on" optional htmlFor="est-assumptions" error={err("assumptions")} hint="What the price assumes, one per line.">
        <Textarea id="est-assumptions" value={assumptions} onChange={(e) => setAssumptions(e.target.value)} rows={3} invalid={Boolean(err("assumptions"))} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Timeline" optional htmlFor="est-timeline" error={err("timeline")}>
          <Input id="est-timeline" value={timeline} onChange={(e) => setTimeline(e.target.value)} maxLength={ESTIMATE_LIMITS.timeline} placeholder="How long the work usually takes" />
        </Field>
        <Field label="Valid until" htmlFor="est-valid" error={err("validUntil")}>
          <Input id="est-valid" type="date" value={validUntil} min={today} onChange={(e) => setValidUntil(e.target.value)} required invalid={Boolean(err("validUntil"))} />
        </Field>
      </div>

      <div className="sticky -bottom-4 -mx-5 flex flex-wrap justify-end gap-2 border-t border-line bg-surface px-5 py-3">
        <Button variant="secondary" onClick={onClose} disabled={form.pending}>
          Cancel
        </Button>
        <Button type="submit" loading={form.pending}>
          Save estimate
        </Button>
      </div>
    </form>
  );
}

function DollarInput({ id, value, onChange, invalid }: { id: string; value: string; onChange: (value: string) => void; invalid: boolean }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true">
        $
      </span>
      <Input id={id} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} className="pl-7" invalid={invalid} />
    </div>
  );
}
