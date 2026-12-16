"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { ApiError, api, errorText } from "@/lib/client/api";
import type { PriceBookService, PriceUpdate } from "@/lib/dto/price-book";
import { cn } from "@/lib/cn";
import { MoneyInput } from "./money-input";
import { Toggle } from "./toggle";

interface Props {
  /** The price book, as `listPriceBook()` returns it. */
  services: PriceBookService[];
  /** Called with the stored price book after a successful save. */
  onSaved?(services: PriceBookService[]): void;
  /** Label of the save button. */
  saveLabel?: string;
}

interface Row {
  id: string;
  low: number | null;
  high: number | null;
  active: boolean;
}

const rowsOf = (services: PriceBookService[]): Row[] => services.map((s) => ({ id: s.id, low: s.priceLowCents, high: s.priceHighCents, active: s.active }));

/**
 * Every service with its low and high price and an on / off switch, saved in
 * one go: the price check of the first-run setup. All rows are stored
 * together or not at all.
 */
export function QuickPrices({ services, onSaved, saveLabel = "Save prices" }: Props) {
  const [rows, setRows] = useState(() => rowsOf(services));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});
  const [status, setStatus] = useState("");

  const set = (i: number, patch: Partial<Row>) => {
    setRows((all) => all.map((r, k) => (k === i ? { ...r, ...patch } : r)));
    setRowErrors((all) => Object.fromEntries(Object.entries(all).filter(([row]) => Number(row) !== i)));
    setStatus("");
  };

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const local: Record<number, string> = {};
    rows.forEach((r, i) => {
      if (r.low === null || r.high === null) local[i] = "Enter both prices in dollars.";
      else if (r.high < r.low) local[i] = "The high price must be at least the low price.";
    });
    setRowErrors(local);
    if (Object.keys(local).length) {
      setError("Check the prices marked below.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const updates: PriceUpdate[] = rows.map((r) => ({ id: r.id, priceLowCents: r.low ?? 0, priceHighCents: r.high ?? 0, active: r.active }));
      const result = await api<{ services: PriceBookService[] }>("/api/app/services", { method: "PATCH", body: { updates } });
      setRows(rowsOf(result.services));
      setStatus("Prices saved.");
      onSaved?.(result.services);
    } catch (err) {
      const fields = err instanceof ApiError ? err.fields : {};
      const byRow: Record<number, string> = {};
      for (const [path, message] of Object.entries(fields)) {
        const match = /^updates\.(\d+)/.exec(path);
        if (match) byRow[Number(match[1])] = message;
      }
      setRowErrors(byRow);
      setError(Object.keys(byRow).length ? "Check the prices marked below." : errorText(err));
    } finally {
      setPending(false);
    }
  }

  if (!services.length) return <p className="text-sm text-muted">There are no services in your price book yet.</p>;

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <ul className="divide-y divide-line rounded-(--radius-card) border border-line bg-surface">
        {services.map((s, i) => {
          const row = rows[i];
          const problem = rowErrors[i];
          return (
            <li key={s.id} className={cn("px-4 py-3.5", !row.active && "bg-paper/70")}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className={cn("font-semibold leading-snug", row.active ? "text-ink" : "text-muted")}>{s.name}</p>
                  <p className="text-sm text-muted">{row.active ? s.unitLabel : "Not offered"}</p>
                </div>
                <Toggle className="-mr-1.5 -mt-2" aria-label={`Offer ${s.name}`} checked={row.active} onChange={(e) => set(i, { active: e.target.checked })} />
              </div>
              <div className="mt-2 flex items-center gap-2 sm:max-w-sm">
                <div className="min-w-0 flex-1">
                  <label htmlFor={`qp-low-${i}`} className="sr-only">
                    {s.name}, low price {s.unitLabel}
                  </label>
                  <MoneyInput id={`qp-low-${i}`} cents={row.low} invalid={Boolean(problem)} className="h-11" onCents={(low) => set(i, { low })} />
                </div>
                <span className="text-sm text-muted" aria-hidden="true">
                  to
                </span>
                <div className="min-w-0 flex-1">
                  <label htmlFor={`qp-high-${i}`} className="sr-only">
                    {s.name}, high price {s.unitLabel}
                  </label>
                  <MoneyInput id={`qp-high-${i}`} cents={row.high} invalid={Boolean(problem)} className="h-11" onCents={(high) => set(i, { high })} />
                </div>
              </div>
              {problem ? (
                <p role="alert" className="mt-1.5 text-sm font-medium text-danger">
                  {problem}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={pending}>
          {saveLabel}
        </Button>
        <p aria-live="polite" className="text-sm font-medium text-ok">
          {status}
        </p>
      </div>
    </form>
  );
}
