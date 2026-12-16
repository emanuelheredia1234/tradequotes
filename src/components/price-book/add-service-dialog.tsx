"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, LinkButton } from "@/components/ui/button";
import { Badge, Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import type { PriceBookService, TradeCatalogEntry } from "@/lib/dto/price-book";
import { formatRange, plural } from "@/lib/format";
import { cn } from "@/lib/cn";

interface Props {
  open: boolean;
  onClose(): void;
  /** The business's own trade first. */
  catalog: TradeCatalogEntry[];
  /** Keys already in the price book. */
  have: ReadonlySet<string>;
}

/** Adds services from a standard trade list, or sends the contractor to a blank service. */
export function AddServiceDialog({ open, onClose, catalog, have }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [tradeId, setTradeId] = useState(catalog[0]?.id ?? "");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trade = catalog.find((t) => t.id === tradeId) ?? catalog[0];

  function close() {
    setPicked(new Set());
    setError(null);
    onClose();
  }

  async function add() {
    setPending(true);
    setError(null);
    try {
      const result = await api<{ added: PriceBookService[] }>("/api/app/services", { method: "POST", body: { source: "trade", tradeId: trade.id, keys: [...picked] } });
      toast.success(`Added ${plural(result.added.length, "service")}. Check the prices before customers see them.`);
      router.refresh();
      close();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Add a service"
      description="Start from a standard list and adjust the prices, or set one up from scratch."
      size="lg"
      footer={
        <>
          <LinkButton href="/app/settings/services/new" variant="secondary" className="mr-auto">
            Start from scratch
          </LinkButton>
          <Button onClick={add} loading={pending} disabled={picked.size === 0}>
            {picked.size ? `Add ${plural(picked.size, "service")}` : "Add services"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Trade list" htmlFor="trade-list" hint={tradeId === catalog[0]?.id ? "This is your trade. Other trades are in the list too." : undefined}>
          <Select
            id="trade-list"
            value={trade?.id}
            onChange={(e) => {
              setTradeId(e.target.value);
              setPicked(new Set());
            }}
          >
            {catalog.map((t, i) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <fieldset>
          <legend className="sr-only">Services on the {trade?.name} list</legend>
          <ul className="divide-y divide-line rounded-(--radius-control) border border-line">
            {trade?.services.map((s) => {
              const already = have.has(s.key);
              const checked = already || picked.has(s.key);
              return (
                <li key={s.key}>
                  <label className={cn("flex gap-3 px-4 py-3.5", already ? "cursor-default bg-paper" : "cursor-pointer hover:bg-paper")}>
                    <input
                      type="checkbox"
                      className="mt-0.5 size-5 shrink-0 accent-(--brand)"
                      checked={checked}
                      disabled={already}
                      onChange={(e) =>
                        setPicked((all) => {
                          const next = new Set(all);
                          if (e.target.checked) next.add(s.key);
                          else next.delete(s.key);
                          return next;
                        })
                      }
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-semibold text-ink">{s.name}</span>
                        {already ? <Badge tone="ok">In your price book</Badge> : null}
                      </span>
                      <span className="mt-0.5 block text-sm text-muted">{s.description}</span>
                      <span className="mt-1 block text-sm font-medium text-ink-2 tabular">
                        Standard price {formatRange(s.priceLowCents, s.priceHighCents)} {s.unitLabel}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
        <p className="text-sm text-muted">Standard prices are typical starting points, not your prices. Change them to what you charge before customers see them.</p>
      </div>
    </Dialog>
  );
}
