"use client";

import { FlaskConical } from "lucide-react";
import { useEffect, useState } from "react";
import { Card, CardBody, CardHeader, Badge, Notice } from "@/components/ui/card";
import { Checkbox, Input, Select } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/progress";
import { ApiError, api, errorText } from "@/lib/client/api";
import { isSizedUnit, unitInfo, type AnswerInput, type PricePreview, type ServiceFields } from "@/lib/dto/price-book";
import { formatMoney, formatRange } from "@/lib/format";
import { cn } from "@/lib/cn";
import type { QuestionDraft } from "./draft";

/** The answer for one request: `key` says which inputs it belongs to, so a newer edit shows as loading. */
type Outcome = { key: string } & ({ status: "ready"; preview: PricePreview } | { status: "invalid"; message: string } | { status: "failed"; message: string });

const DEBOUNCE_MS = 350;

/** The answer a sample starts with: the choice that leaves the price as it is, or the first one. */
function startingAnswer(q: QuestionDraft): AnswerInput | undefined {
  if (q.type === "select") {
    const plain = q.options.findIndex((o) => o.effect.qty === null && o.effect.percent === null && o.effect.addLow === null);
    return `#${plain === -1 ? 0 : plain}`;
  }
  if (q.type === "boolean") return false;
  return undefined;
}

const SIZE_SOURCE: Record<PricePreview["quantitySource"], string> = {
  answer: "from their answer",
  option: "from the size they picked",
  default: "your typical size, since they did not say",
  override: "",
};

interface Props {
  fields: ServiceFields;
  /** Same order as `fields.questions`; answers are kept per question while labels change. */
  questions: QuestionDraft[];
}

/**
 * "Try it": pick answers as a customer would and see the range they would be
 * shown. The number comes from the server's estimate engine, never from
 * arithmetic in the browser, so it cannot drift from what customers get.
 */
export function TryIt({ fields, questions }: Props) {
  // Keyed by the question's editing id; choices by their position, so renaming a choice keeps the pick.
  const [answers, setAnswers] = useState<Record<string, AnswerInput | undefined>>({});
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [lastGood, setLastGood] = useState<PricePreview | null>(null);

  const answerOf = (q: QuestionDraft) => (q.uid in answers ? answers[q.uid] : startingAnswer(q));
  const payload: Record<string, AnswerInput> = {};
  fields.questions.forEach((question, i) => {
    const draft = questions[i];
    const value = draft ? answerOf(draft) : undefined;
    if (value === undefined || value === "") return;
    if (question.type === "select" && typeof value === "string") {
      const option = question.options[Number(value.slice(1))];
      if (option) payload[question.key] = option.value;
    } else payload[question.key] = value;
  });
  // A name is not needed to price anything, so a service still being set up is previewed as soon as it has prices.
  const key = JSON.stringify({ service: { ...fields, name: fields.name || "New service" }, answers: payload });
  // Without both prices there is nothing to price; asking the server would only return an error.
  const hasPrices = Number.isFinite(fields.priceLowCents) && Number.isFinite(fields.priceHighCents);

  useEffect(() => {
    if (!hasPrices) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await api<{ preview: PricePreview }>("/api/app/services/preview", { method: "POST", body: JSON.parse(key) as unknown, signal: controller.signal });
        setOutcome({ key, status: "ready", preview: result.preview });
        setLastGood(result.preview);
      } catch (err) {
        if (controller.signal.aborted) return;
        setOutcome(err instanceof ApiError && err.status === 400 ? { key, status: "invalid", message: Object.values(err.fields)[0] ?? err.message } : { key, status: "failed", message: errorText(err) });
      }
    }, DEBOUNCE_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [key, hasPrices]);

  const loading = hasPrices && outcome?.key !== key;
  const state = loading ? null : outcome;
  const preview = state?.status === "ready" ? state.preview : loading ? lastGood : null;
  const noun = unitInfo(fields.unit).quantityNoun;
  const priced = questions.filter((q) => q.type !== "text");

  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <FlaskConical className="size-[18px] text-muted" aria-hidden="true" />
            Try it
          </span>
        }
        description="Answer like a customer would and see the price they get. Nothing is saved or sent."
      />
      <CardBody className="space-y-5">
        {priced.length ? (
          <div className="space-y-4">
            {questions.map((q, i) => {
              if (q.type === "text") return null;
              const id = `try-${i}`;
              const value = answerOf(q);
              const label = q.label.trim() || `Question ${i + 1}`;
              const set = (v: AnswerInput | undefined) => setAnswers((all) => ({ ...all, [q.uid]: v }));
              const questionKey = fields.questions[i]?.key;
              const answerError = preview && questionKey ? (preview.answerErrors[questionKey] ?? null) : null;
              if (q.type === "boolean") return <Checkbox key={q.uid} id={id} label={label} checked={value === true} onChange={(e) => set(e.target.checked)} />;
              return (
                <div key={q.uid} className="space-y-1.5">
                  <label htmlFor={id} className="block text-sm font-semibold text-ink">
                    {label}
                  </label>
                  {q.type === "select" ? (
                    <Select id={id} value={typeof value === "string" ? value : ""} onChange={(e) => set(e.target.value)} className="h-11 text-[15px]">
                      {q.options.map((o, j) => (
                        <option key={o.uid} value={`#${j}`}>
                          {o.label.trim() || `Choice ${j + 1}`}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    // Sent as typed: the engine reads "1,200" and "2.5" exactly as the quote form does, and a half-typed "2." stays on screen.
                    <Input
                      id={id}
                      inputMode="decimal"
                      className="h-11 tabular"
                      value={value === undefined ? "" : String(value)}
                      placeholder={q.quantity ? `Blank uses ${fields.defaultQty || "your typical size"}` : "Leave blank"}
                      invalid={Boolean(answerError)}
                      aria-describedby={answerError ? `${id}-error` : undefined}
                      onChange={(e) => set(e.target.value.trim() === "" ? undefined : e.target.value)}
                    />
                  )}
                  {answerError ? (
                    <p id={`${id}-error`} className="text-sm font-medium text-warn">
                      {answerError} The quote form asks customers to fix this before it shows a price.
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-sm text-muted">This service asks no questions that change the price, so every customer gets the same range.</p>
        )}

        <div className="rounded-(--radius-control) bg-paper p-4" aria-live="polite" aria-busy={loading}>
          {!hasPrices ? (
            <p className="text-sm text-muted">Enter your low and high price to see the range a customer would get.</p>
          ) : state?.status === "invalid" ? (
            <Notice tone="warn" title="Not ready to price yet">
              {state.message}
            </Notice>
          ) : state?.status === "failed" ? (
            <Notice tone="danger">{state.message}</Notice>
          ) : preview ? (
            <div className={cn("transition-opacity", loading && "opacity-60")}>
              <p className="text-sm text-muted">Your customer sees</p>
              <p className="tabular mt-0.5 text-[28px] font-extrabold leading-tight tracking-tight text-ink">{formatRange(preview.lowCents, preview.highCents)}</p>
              <ul className="mt-2 space-y-1 text-sm text-muted">
                {isSizedUnit(fields.unit) ? (
                  <li>
                    Size: <span className="font-semibold text-ink-2 tabular">{preview.quantity.toLocaleString("en-US")} {preview.quantity === 1 ? noun.replace(/s$/, "") : noun}</span>, {SIZE_SOURCE[preview.quantitySource]}
                  </li>
                ) : null}
                {preview.atMinimum ? <li className="font-medium text-warn">Your minimum charge set the low end.</li> : null}
                <li>
                  Before rounding: <span className="tabular">{formatRange(preview.exactLowCents, preview.exactHighCents)}</span>
                </li>
              </ul>
              {preview.tiers.length ? (
                <div className="mt-4 border-t border-line pt-3">
                  <p className="text-sm font-semibold text-ink">Good, better and best options they also see</p>
                  <ul className="mt-2 space-y-1.5">
                    {preview.tiers.map((tier) => (
                      <li key={tier.key} className="flex items-baseline justify-between gap-3 text-sm">
                        <span className="min-w-0 text-ink-2">
                          {tier.label}
                          {tier.selected ? (
                            <Badge tone="brand" className="ml-1.5">
                              Picked
                            </Badge>
                          ) : null}
                        </span>
                        <span className="shrink-0 font-semibold text-ink tabular">{formatRange(tier.totalLowCents, tier.totalHighCents)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {preview.highCents > 0 && preview.lowCents > 0 && preview.highCents / preview.lowCents > 2 ? (
                <p className="mt-3 text-sm text-warn">
                  The high end is more than twice the low end ({formatMoney(preview.highCents - preview.lowCents)} apart). A question about size or grade narrows it.
                </p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-2" aria-hidden="true">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-8 w-48" />
              <Skeleton className="h-4 w-full" />
            </div>
          )}
        </div>
      </CardBody>
    </Card>
  );
}
