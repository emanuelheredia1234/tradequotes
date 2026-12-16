"use client";

import { ArrowDown, ArrowUp, ChevronDown, Hash, ListChecks, Plus, ToggleLeft, Trash2, Type, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/card";
import { Checkbox, Field, Input, Select } from "@/components/ui/field";
import { MAX_OPTIONS, MIN_OPTIONS, QUESTION_KINDS } from "@/lib/dto/price-book";
import { cn } from "@/lib/cn";
import { effectKind, kindChoices, newOption, setsSize, withKind, type EffectDraft, type QuestionDraft, type QuestionType } from "./draft";

export const KIND_ICONS: Record<QuestionType, typeof Hash> = { select: ListChecks, number: Hash, boolean: ToggleLeft, text: Type };

interface EffectProps {
  /** DOM id prefix, e.g. "q0-o1". */
  id: string;
  /** Server path of the effect, e.g. "questions.0.options.1" or "questions.0.whenTrue". */
  path: string;
  effect: EffectDraft;
  onChange(effect: EffectDraft): void;
  allowQty: boolean;
  /** Another question already sets the size. */
  sizeTaken: boolean;
  quantityNoun: string;
  error(path: string): string | null;
  /** "this choice", "yes" */
  subject: string;
}

function SmallNumber({ id, label, value, onChange, prefix, suffix, invalid, placeholder, className }: { id: string; label: string; value: string; onChange(v: string): void; prefix?: string; suffix?: string; invalid: boolean; placeholder?: string; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-muted">
        {label}
      </label>
      <div className="relative">
        {prefix ? <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted">{prefix}</span> : null}
        <Input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          placeholder={placeholder}
          invalid={invalid}
          onChange={(e) => onChange(e.target.value)}
          className={cn("h-11 tabular", prefix ? "pl-7" : "px-3", suffix ? "pr-14" : "")}
        />
        {suffix ? <span aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 max-w-12 -translate-y-1/2 truncate text-sm text-muted">{suffix}</span> : null}
      </div>
    </div>
  );
}

/** What one answer does to the price, in plain words, with the numbers it needs. */
export function EffectEditor({ id, path, effect, onChange, allowQty, sizeTaken, quantityNoun, error, subject }: EffectProps) {
  const kind = effectKind(effect);
  const choices = kindChoices(kind, allowQty);
  const messages = [error(path), error(`${path}.qty`), error(`${path}.multiply`), error(`${path}.addLow`), error(`${path}.addHigh`)].filter(Boolean);
  return (
    <div className="space-y-2">
      <label htmlFor={`${id}-kind`} className="sr-only">
        What {subject} does to the price
      </label>
      <Select id={`${id}-kind`} value={kind} className="h-11 text-[15px]" onChange={(e) => onChange(withKind(effect, e.target.value))}>
        {choices.map((c) => (
          <option key={c.value} value={c.value} disabled={c.value.includes("qty") && sizeTaken && !kind.includes("qty")}>
            {c.label}
          </option>
        ))}
      </Select>
      {kind !== "none" ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {effect.qty !== null ? (
            <SmallNumber id={`${id}-qty`} label="Size" value={effect.qty} suffix={quantityNoun} invalid={Boolean(error(`${path}.qty`))} onChange={(qty) => onChange({ ...effect, qty })} />
          ) : null}
          {effect.percent !== null ? (
            // Alone on its row on a phone when an added amount follows, so the low and high amounts sit side by side.
            <SmallNumber className={effect.addLow !== null && effect.qty === null ? "max-sm:col-span-2" : undefined} id={`${id}-pct`} label="Price change" value={effect.percent} suffix="%" placeholder="20 or -20" invalid={Boolean(error(`${path}.multiply`))} onChange={(percent) => onChange({ ...effect, percent })} />
          ) : null}
          {effect.addLow !== null ? (
            <>
              <SmallNumber id={`${id}-add-low`} label="Adds, low" prefix="$" value={effect.addLow} invalid={Boolean(error(`${path}.addLow`))} onChange={(addLow) => onChange({ ...effect, addLow })} />
              <SmallNumber id={`${id}-add-high`} label="Adds, high" prefix="$" value={effect.addHigh ?? ""} invalid={Boolean(error(`${path}.addHigh`))} onChange={(addHigh) => onChange({ ...effect, addHigh })} />
            </>
          ) : null}
        </div>
      ) : null}
      {messages.length ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {messages[0]}
        </p>
      ) : null}
    </div>
  );
}

interface QuestionProps {
  index: number;
  count: number;
  question: QuestionDraft;
  onChange(q: QuestionDraft): void;
  onMove(delta: -1 | 1): void;
  onRemove(): void;
  /** Some other question already sets the size. */
  sizeTaken: boolean;
  quantityNoun: string;
  error(path: string): string | null;
  /** Folded questions show a one-line summary, so a long list stays easy to move through on a phone. */
  open: boolean;
  onToggle(): void;
}

function summaryOf(q: QuestionDraft): string {
  const kind = QUESTION_KINDS.find((k) => k.type === q.type)?.label ?? "";
  if (q.type === "select") return `${kind}, ${q.options.length} choices`;
  return kind;
}

export function QuestionEditor({ index, count, question: q, onChange, onMove, onRemove, sizeTaken, quantityNoun, error, open, onToggle }: QuestionProps) {
  const id = `q${index}`;
  const path = `questions.${index}`;
  const Icon = KIND_ICONS[q.type];
  const set = (patch: Partial<QuestionDraft>) => onChange({ ...q, ...patch });
  const whole = error(path);

  function changeType(type: QuestionType) {
    const options = type === "select" && q.options.length < MIN_OPTIONS ? [...q.options, ...Array.from({ length: MIN_OPTIONS - q.options.length }, () => newOption())] : q.options;
    onChange({ ...q, type, options, quantity: type === "number" ? q.quantity : false });
  }

  return (
    <li className={cn("-mx-2 rounded-(--radius-card) border bg-surface sm:mx-0", whole ? "border-danger/50" : "border-line")}>
      <div className={cn("flex items-center gap-1 py-1.5 pl-4 pr-1.5", open && "border-b border-line")}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={`${id}-body`}
          className="-my-1.5 -ml-4 flex min-h-14 min-w-0 flex-1 items-center gap-2 rounded-tl-(--radius-card) py-2 pl-4 pr-1 text-left hover:bg-sunken/60"
        >
          <Icon className="size-4 shrink-0 text-muted" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-ink-2">
              Question {index + 1}
              {setsSize(q) ? <Badge tone="info">Sets the size</Badge> : null}
            </span>
            {!open ? (
              <>
                <span className="mt-0.5 line-clamp-2 text-sm text-ink">{q.label.trim() || "No question yet"}</span>
                <span className="block text-xs text-muted">{summaryOf(q)}</span>
              </>
            ) : null}
          </span>
          <ChevronDown className={cn("size-[18px] shrink-0 text-muted transition-transform", open && "rotate-180")} aria-hidden="true" />
          <span className="sr-only">{open ? "Fold" : "Open"}</span>
        </button>
        <button type="button" disabled={index === 0} onClick={() => onMove(-1)} className="inline-flex size-11 items-center justify-center rounded-lg text-muted hover:bg-sunken hover:text-ink disabled:opacity-30" aria-label={`Move question ${index + 1} up`}>
          <ArrowUp className="size-[18px]" aria-hidden="true" />
        </button>
        <button type="button" disabled={index === count - 1} onClick={() => onMove(1)} className="inline-flex size-11 items-center justify-center rounded-lg text-muted hover:bg-sunken hover:text-ink disabled:opacity-30" aria-label={`Move question ${index + 1} down`}>
          <ArrowDown className="size-[18px]" aria-hidden="true" />
        </button>
        <button type="button" onClick={onRemove} className="inline-flex size-11 items-center justify-center rounded-lg text-muted hover:bg-danger-soft hover:text-danger" aria-label={`Remove question ${index + 1}`}>
          <Trash2 className="size-[18px]" aria-hidden="true" />
        </button>
      </div>

      {open ? (
        <div id={`${id}-body`} className="space-y-4 p-3 sm:p-4">
          {whole ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {whole}
            </p>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_200px]">
            <Field label="Question" htmlFor={`${id}-label`} error={error(`${path}.label`) ?? error(`${path}.key`)}>
              <Input id={`${id}-label`} value={q.label} maxLength={80} invalid={Boolean(error(`${path}.label`))} onChange={(e) => set({ label: e.target.value })} />
            </Field>
            <Field label="Answer" htmlFor={`${id}-type`}>
              <Select id={`${id}-type`} value={q.type} onChange={(e) => changeType(e.target.value as QuestionType)}>
                {QUESTION_KINDS.map((k) => (
                  <option key={k.type} value={k.type}>
                    {k.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <Field label="Hint under the question" htmlFor={`${id}-help`} optional error={error(`${path}.help`)}>
            <Input id={`${id}-help`} value={q.help} maxLength={160} onChange={(e) => set({ help: e.target.value })} />
          </Field>

          {q.type === "number" ? (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-3">
                <Field label="Unit" htmlFor={`${id}-unit`} optional error={error(`${path}.unit`)}>
                  <Input id={`${id}-unit`} value={q.unit} maxLength={20} onChange={(e) => set({ unit: e.target.value })} />
                </Field>
                <Field label="Smallest" htmlFor={`${id}-min`} optional error={error(`${path}.min`)}>
                  <Input id={`${id}-min`} inputMode="decimal" value={q.min} className="tabular" invalid={Boolean(error(`${path}.min`))} onChange={(e) => set({ min: e.target.value })} />
                </Field>
                <Field label="Largest" htmlFor={`${id}-max`} optional error={error(`${path}.max`)}>
                  <Input id={`${id}-max`} inputMode="decimal" value={q.max} className="tabular" invalid={Boolean(error(`${path}.max`))} onChange={(e) => set({ max: e.target.value })} />
                </Field>
              </div>
              <Checkbox
                id={`${id}-quantity`}
                label="The answer is the size of the job"
                description={sizeTaken && !q.quantity ? "Another question already sets the size." : `The price is the answer times your price ${quantityNoun === "jobs" ? "per job" : `per ${quantityNoun}`}.`}
                checked={q.quantity}
                disabled={sizeTaken && !q.quantity}
                onChange={(e) => set({ quantity: e.target.checked })}
              />
            </div>
          ) : null}

          {q.type === "select" ? (
            <fieldset className="space-y-3">
              <legend className="mb-2 text-sm font-semibold text-ink">Choices and what each does to the price</legend>
              {error(`${path}.options`) ? (
                <p role="alert" className="text-sm font-medium text-danger">
                  {error(`${path}.options`)}
                </p>
              ) : null}
              <ol className="space-y-3">
                {q.options.map((option, j) => {
                  const optionPath = `${path}.options.${j}`;
                  return (
                    <li key={option.uid} className="space-y-2 rounded-(--radius-control) bg-paper p-2.5 sm:p-3">
                      {/* The remove button sits beside the name only, so the name and the effect below use the full width on a phone. */}
                      <div className="flex items-center gap-1">
                        <label htmlFor={`${id}-o${j}-label`} className="sr-only">
                          Choice {j + 1}
                        </label>
                        <Input
                          id={`${id}-o${j}-label`}
                          value={option.label}
                          maxLength={60}
                          placeholder={`Choice ${j + 1}`}
                          className="h-11 min-w-0 flex-1"
                          invalid={Boolean(error(`${optionPath}.label`) ?? error(`${optionPath}.value`))}
                          aria-describedby={error(`${optionPath}.label`) ?? error(`${optionPath}.value`) ? `${id}-o${j}-error` : undefined}
                          onChange={(e) => set({ options: q.options.map((o, k) => (k === j ? { ...o, label: e.target.value } : o)) })}
                        />
                        <button
                          type="button"
                          disabled={q.options.length <= MIN_OPTIONS}
                          onClick={() => set({ options: q.options.filter((_, k) => k !== j) })}
                          className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-danger-soft hover:text-danger disabled:opacity-30"
                          aria-label={`Remove choice ${j + 1}${option.label ? `, ${option.label}` : ""}`}
                        >
                          <X className="size-[18px]" aria-hidden="true" />
                        </button>
                      </div>
                      {error(`${optionPath}.label`) ?? error(`${optionPath}.value`) ? (
                        <p id={`${id}-o${j}-error`} role="alert" className="text-sm font-medium text-danger">
                          {error(`${optionPath}.label`) ?? error(`${optionPath}.value`)}
                        </p>
                      ) : null}
                      <EffectEditor
                        id={`${id}-o${j}`}
                        path={optionPath}
                        effect={option.effect}
                        allowQty
                        sizeTaken={sizeTaken}
                        quantityNoun={quantityNoun}
                        subject={`choice ${j + 1}`}
                        error={error}
                        onChange={(effect) => set({ options: q.options.map((o, k) => (k === j ? { ...o, effect } : o)) })}
                      />
                    </li>
                  );
                })}
              </ol>
              <Button variant="ghost" size="sm" className="-ml-2 h-10" disabled={q.options.length >= MAX_OPTIONS} onClick={() => set({ options: [...q.options, newOption()] })} icon={<Plus className="size-4" aria-hidden="true" />}>
                Add a choice
              </Button>
            </fieldset>
          ) : null}

          {q.type === "boolean" ? (
            <div className="space-y-2">
              <p className="text-sm font-semibold text-ink">When the customer answers yes</p>
              <EffectEditor
                id={`${id}-yes`}
                path={`${path}.whenTrue`}
                effect={q.whenTrue}
                allowQty={false}
                sizeTaken={sizeTaken}
                quantityNoun={quantityNoun}
                subject="yes"
                error={error}
                onChange={(whenTrue) => set({ whenTrue })}
              />
            </div>
          ) : null}

          {q.type === "text" ? <p className="text-sm text-muted">You see their answer with the request. It does not change the price.</p> : null}

          <Checkbox id={`${id}-required`} label="Customers must answer" checked={q.required} onChange={(e) => set({ required: e.target.checked })} />
        </div>
      ) : null}
    </li>
  );
}
