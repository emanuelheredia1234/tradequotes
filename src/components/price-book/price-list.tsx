"use client";

import { ArrowDown, ArrowUp, ChevronRight, ListOrdered, Plus, RotateCcw, Tags } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import { Button, LinkButton } from "@/components/ui/button";
import { Badge, Card, CardBody, CardHeader, EmptyState } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import type { PriceBookService, TradeCatalogEntry } from "@/lib/dto/price-book";
import { formatMoney, plural } from "@/lib/format";
import { cn } from "@/lib/cn";
import { AddServiceDialog } from "./add-service-dialog";
import { MoneyInput } from "./money-input";
import { Toggle } from "./toggle";

interface Props {
  services: PriceBookService[];
  catalog: TradeCatalogEntry[];
  tradeName: string;
}

interface RowProps {
  service: PriceBookService;
  index: number;
  count: number;
  reordering: boolean;
  onMove(delta: -1 | 1): void;
  onSaved(service: PriceBookService): void;
}

function meta(s: PriceBookService): string {
  const parts = [s.unitLabel];
  if (s.minChargeCents > 0) parts.push(`minimum ${formatMoney(s.minChargeCents)}`);
  parts.push(s.questions.length ? plural(s.questions.length, "question") : "no questions");
  return parts.join(" · ");
}

/** One service: name, quick low / high price edit, on / off switch and the way into the full editor. */
function ServiceRow({ service, index, count, reordering, onMove, onSaved }: RowProps) {
  const toast = useToast();
  const [low, setLow] = useState<number | null>(service.priceLowCents);
  const [high, setHigh] = useState<number | null>(service.priceHighCents);
  const [base, setBase] = useState(service);
  const [saving, setSaving] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // New data from the server (after a save elsewhere) replaces the inputs unless they hold unsaved edits.
  if (service !== base) {
    setBase(service);
    if (low === base.priceLowCents && high === base.priceHighCents) {
      setLow(service.priceLowCents);
      setHigh(service.priceHighCents);
    }
  }
  const dirty = low !== service.priceLowCents || high !== service.priceHighCents;
  const ids = { low: `low-${service.id}`, high: `high-${service.id}`, error: `price-error-${service.id}` };

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (low === null || high === null) return setError("Enter both prices in dollars.");
    if (high < low) return setError("The high price must be at least the low price.");
    setSaving(true);
    setError(null);
    try {
      const result = await api<{ service: PriceBookService }>(`/api/app/services/${service.id}`, { method: "PATCH", body: { priceLowCents: low, priceHighCents: high } });
      onSaved(result.service);
      toast.success(`${service.name}: new estimates use ${formatMoney(low)} to ${formatMoney(high)} ${service.unitLabel}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  async function toggle(active: boolean) {
    setSwitching(true);
    try {
      const result = await api<{ service: PriceBookService }>(`/api/app/services/${service.id}`, { method: "PATCH", body: { active } });
      onSaved(result.service);
      toast.success(active ? `${service.name} is on your quote form` : `${service.name} is hidden from customers`);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setSwitching(false);
    }
  }

  return (
    <li className={cn("px-4 py-4 sm:px-5", !service.active && "bg-paper/70")}>
      <form onSubmit={save} noValidate className="flex flex-wrap items-center gap-x-4 gap-y-3 md:flex-nowrap">
        {reordering ? (
          <div className="order-first flex shrink-0 gap-1">
            <button type="button" disabled={index === 0} onClick={() => onMove(-1)} className="inline-flex size-11 items-center justify-center rounded-lg border border-line-strong bg-surface text-ink-2 hover:bg-sunken disabled:opacity-30" aria-label={`Move ${service.name} up`}>
              <ArrowUp className="size-[18px]" aria-hidden="true" />
            </button>
            <button type="button" disabled={index === count - 1} onClick={() => onMove(1)} className="inline-flex size-11 items-center justify-center rounded-lg border border-line-strong bg-surface text-ink-2 hover:bg-sunken disabled:opacity-30" aria-label={`Move ${service.name} down`}>
              <ArrowDown className="size-[18px]" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        <div className="flex min-w-0 flex-1 basis-full items-start justify-between gap-3 md:basis-auto">
          <div className="min-w-0">
            <h3 className={cn("font-semibold leading-snug", service.active ? "text-ink" : "text-muted")}>
              <Link href={`/app/settings/services/${service.id}`} className="rounded hover:underline">
                {service.name}
              </Link>
            </h3>
            <p className="mt-0.5 text-sm text-muted">{meta(service)}</p>
            {!service.active ? (
              <Badge className="mt-1.5">Hidden from customers</Badge>
            ) : null}
          </div>
          <Toggle className="-mr-1.5 -mt-2 md:hidden" aria-label={`Offer ${service.name} on the quote form`} checked={service.active} disabled={switching} onChange={(e) => toggle(e.target.checked)} />
        </div>

        {!reordering ? (
          <>
            <div className="flex w-full items-center gap-2 md:w-auto">
              <div className="min-w-0 flex-1 md:w-28 md:flex-none">
                <label htmlFor={ids.low} className="sr-only">
                  {service.name}, low price {service.unitLabel}
                </label>
                <MoneyInput id={ids.low} cents={low} invalid={Boolean(error)} aria-describedby={error ? ids.error : undefined} className="h-11" onCents={(c) => { setLow(c); setError(null); }} />
              </div>
              <span className="text-sm text-muted" aria-hidden="true">
                to
              </span>
              <div className="min-w-0 flex-1 md:w-28 md:flex-none">
                <label htmlFor={ids.high} className="sr-only">
                  {service.name}, high price {service.unitLabel}
                </label>
                <MoneyInput id={ids.high} cents={high} invalid={Boolean(error)} aria-describedby={error ? ids.error : undefined} className="h-11" onCents={(c) => { setHigh(c); setError(null); }} />
              </div>
              {dirty ? (
                <Button type="submit" loading={saving} className="h-11 shrink-0 px-4">
                  Save
                </Button>
              ) : (
                <LinkButton href={`/app/settings/services/${service.id}`} variant="ghost" className="h-11 shrink-0 gap-1 px-3" aria-label={`Edit ${service.name}`}>
                  <span className="hidden sm:inline">Edit</span>
                  <ChevronRight className="size-[18px]" aria-hidden="true" />
                </LinkButton>
              )}
            </div>
            <Toggle className="hidden md:inline-flex" aria-label={`Offer ${service.name} on the quote form`} checked={service.active} disabled={switching} onChange={(e) => toggle(e.target.checked)} />
          </>
        ) : null}
      </form>
      {error || dirty ? (
        <p id={ids.error} role={error ? "alert" : undefined} className={cn("mt-2 text-sm", error ? "font-medium text-danger" : "text-muted")}>
          {error ??
            (
              <>
                Not saved yet.{" "}
                <button
                  type="button"
                  className="font-semibold text-ink-2 underline underline-offset-2"
                  onClick={() => {
                    setLow(service.priceLowCents);
                    setHigh(service.priceHighCents);
                  }}
                >
                  Undo
                </button>
              </>
            )}
        </p>
      ) : null}
    </li>
  );
}

/** The price book: every service in quote-form order, with the edits a contractor makes most. */
export function PriceList({ services: initial, catalog, tradeName }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [services, setServices] = useState(initial);
  const [source, setSource] = useState(initial);
  if (initial !== source) {
    setSource(initial);
    setServices(initial);
  }
  const [adding, setAdding] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const have = useMemo(() => new Set(services.map((s) => s.key)), [services]);
  const offered = services.filter((s) => s.active).length;
  const linked = services.filter((s) => s.requestCount > 0).length;

  async function move(index: number, delta: -1 | 1) {
    const before = services;
    const next = [...services];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    setServices(next);
    try {
      const result = await api<{ services: PriceBookService[] }>("/api/app/services/reorder", { method: "POST", body: { ids: next.map((s) => s.id) } });
      setServices(result.services);
    } catch (err) {
      setServices(before);
      toast.error(errorText(err));
    }
  }

  async function reset() {
    setResetting(true);
    try {
      const result = await api<{ services: PriceBookService[]; keptOff: number }>("/api/app/services/reset", { method: "POST", body: { confirm: true } });
      setServices(result.services);
      setConfirmReset(false);
      toast.success(result.keptOff ? `Standard list restored. ${plural(result.keptOff, "older service")} kept, switched off.` : "Standard list restored");
      router.refresh();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Your services"
          description={services.length ? `${plural(offered, "service")} on your quote form${services.length > offered ? `, ${services.length - offered} hidden` : ""}. Type a new price and tap Save.` : undefined}
          action={
            <div className="flex gap-2">
              {services.length > 1 ? (
                <Button variant={reordering ? "dark" : "secondary"} size="sm" className="h-11" onClick={() => setReordering((r) => !r)} icon={<ListOrdered className="size-4" aria-hidden="true" />} aria-pressed={reordering}>
                  {reordering ? "Done" : "Order"}
                </Button>
              ) : null}
              <Button size="sm" className="h-11" onClick={() => setAdding(true)} icon={<Plus className="size-4" aria-hidden="true" />}>
                Add a service
              </Button>
            </div>
          }
        />
        {services.length ? (
          <>
            {reordering ? <p className="border-b border-line bg-paper px-5 py-2.5 text-sm text-muted">Customers see services in this order. Changes are saved as you move them.</p> : null}
            <ul className="divide-y divide-line">
              {services.map((s, i) => (
                <ServiceRow
                  key={s.id}
                  service={s}
                  index={i}
                  count={services.length}
                  reordering={reordering}
                  onMove={(delta) => move(i, delta)}
                  onSaved={(saved) => setServices((all) => all.map((x) => (x.id === saved.id ? saved : x)))}
                />
              ))}
            </ul>
          </>
        ) : (
          <CardBody>
            <EmptyState
              icon={<Tags className="size-6" aria-hidden="true" />}
              title="No services yet"
              action={
                <Button onClick={() => setAdding(true)} icon={<Plus className="size-4" aria-hidden="true" />}>
                  Add a service
                </Button>
              }
            >
              Your quote form lists the services you add here, and every instant estimate is priced from them. Start from the {tradeName} list and adjust the prices.
            </EmptyState>
          </CardBody>
        )}
      </Card>

      {services.length ? (
        <Card>
          <CardHeader title="Start over" description={`Go back to the standard ${tradeName} list.`} />
          <CardBody>
            <Button variant="secondary" className="h-auto min-h-11 w-full whitespace-normal py-2.5 sm:w-auto" onClick={() => setConfirmReset(true)} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
              Reset to the standard list for my trade
            </Button>
          </CardBody>
        </Card>
      ) : null}

      <AddServiceDialog open={adding} onClose={() => setAdding(false)} catalog={catalog} have={have} />

      <Dialog
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title="Reset your price book?"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmReset(false)}>
              Keep my prices
            </Button>
            <Button variant="danger" onClick={reset} loading={resetting}>
              Reset price book
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm leading-relaxed text-ink-2">
          <p>Your services are replaced by the standard {tradeName} list. You lose:</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>every price you changed</li>
            <li>your own questions and answer settings</li>
            <li>services you added yourself</li>
          </ul>
          {linked ? <p>{plural(linked, "service")} that past quote requests refer to {linked === 1 ? "is" : "are"} kept, so those requests stay readable. Ones not on the standard list are switched off.</p> : null}
          <p className="font-semibold">New estimates use the standard prices straight away.</p>
        </div>
      </Dialog>
    </div>
  );
}
