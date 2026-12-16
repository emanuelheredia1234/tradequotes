"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useState, type ReactNode } from "react";
import { ExternalLink, Pencil, RefreshCw, Send, TriangleAlert } from "lucide-react";
import { Button, Spinner, buttonClass } from "@/components/ui/button";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { usePoll } from "@/components/ui/use-poll";
import { api, errorText } from "@/lib/client/api";
import type { LeadDetail, LeadEstimate, LeadPollState } from "@/lib/dto/leads";
import { firstName, formatRange } from "@/lib/format";
import { cn } from "@/lib/cn";
import { EstimateEditor } from "./estimate-editor";

export type WorkspaceLead = Pick<LeadDetail, "id" | "name" | "email" | "status" | "estimate" | "estimating" | "estimateMode" | "estimatePath" | "today" | "defaultValidUntil">;

interface Workspace {
  lead: WorkspaceLead;
  estimating: boolean;
  openEditor(): void;
  openSend(): void;
  openRecalculate(): void;
}

const WorkspaceContext = createContext<Workspace | null>(null);

function useWorkspace(): Workspace {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("Estimate components must be inside <EstimateWorkspace>");
  return value;
}

const priced = (estimate: LeadEstimate | null): estimate is LeadEstimate => Boolean(estimate && estimate.highCents > 0);

/**
 * Holds the estimate dialogs for the request page. The review banner sits above
 * the request and the estimate card below it, and both open the same dialogs.
 */
export function EstimateWorkspace({ lead, children }: { lead: WorkspaceLead; children: ReactNode }) {
  const router = useRouter();
  const toast = useToast();
  const [dialog, setDialog] = useState<"edit" | "send" | "recalculate" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set the moment a recalculation is accepted, before the refreshed page reports it.
  const [recalculating, setRecalculating] = useState(false);
  const estimating = lead.estimating || recalculating;

  usePoll<{ lead: LeadPollState }>(`/api/app/leads/${lead.id}`, {
    enabled: estimating,
    intervalMs: 2000,
    done: (data) => !data.lead.estimating,
    onData: (data) => {
      if (data.lead.estimating) return;
      setRecalculating(false);
      toast.success("The new estimate is ready");
      router.refresh();
    },
  });

  const open = (which: "edit" | "send" | "recalculate") => {
    setError(null);
    setDialog(which);
  };
  const close = () => {
    if (!busy) setDialog(null);
  };

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ alreadySent: boolean }>(`/api/app/leads/${lead.id}/estimate/send`, { method: "POST" });
      toast.success(result.alreadySent ? "This estimate was already sent" : `Estimate sent to ${firstName(lead.name) || lead.name}`);
      setDialog(null);
      router.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function recalculate() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/app/leads/${lead.id}/estimate/recalculate`, { method: "POST" });
      setRecalculating(true);
      setDialog(null);
      router.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const estimate = lead.estimate;
  const who = firstName(lead.name) || lead.name;

  return (
    <WorkspaceContext.Provider value={{ lead, estimating, openEditor: () => open("edit"), openSend: () => open("send"), openRecalculate: () => open("recalculate") }}>
      {children}

      <EstimateEditor
        open={dialog === "edit"}
        onClose={() => setDialog(null)}
        leadId={lead.id}
        estimate={estimate}
        today={lead.today}
        defaultValidUntil={lead.defaultValidUntil}
        onSaved={() => {
          setDialog(null);
          toast.success("Estimate saved. Send it when you are ready.");
          router.refresh();
        }}
      />

      <Dialog
        open={dialog === "send"}
        onClose={close}
        title={`Send the estimate to ${who}?`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={send} loading={busy} icon={<Send className="size-4" aria-hidden="true" />}>
              Send estimate
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-[15px] leading-relaxed text-ink-2">
          {priced(estimate) ? (
            <p className="tabular text-2xl font-extrabold tracking-tight text-ink">{formatRange(estimate.lowCents, estimate.highCents)}</p>
          ) : null}
          <p>
            {lead.email} gets an email from you with a link to this online estimate, which they can open and book a visit from. If they do not book, the follow-up
            emails in your settings go out on their own.
          </p>
          {error ? <Notice tone="danger">{error}</Notice> : null}
        </div>
      </Dialog>

      <Dialog
        open={dialog === "recalculate"}
        onClose={close}
        title="Recalculate the estimate?"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={recalculate} loading={busy} icon={<RefreshCw className="size-4" aria-hidden="true" />}>
              Recalculate
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-[15px] leading-relaxed text-ink-2">
          <p>A new estimate is built from your price book and the customer&apos;s answers. It replaces the current one, including any changes you made by hand.</p>
          <p>
            {lead.estimateMode === "auto"
              ? `If your settings allow it to go out on its own, ${who} gets it by email right away. Otherwise it waits here for you.`
              : "It waits here for your review before anything is sent."}
          </p>
          {error ? <Notice tone="danger">{error}</Notice> : null}
        </div>
      </Dialog>
    </WorkspaceContext.Provider>
  );
}

/** Shown under the contact details when the estimate is waiting for the contractor. */
export function ReviewBanner() {
  const { lead, estimating, openEditor, openSend } = useWorkspace();
  const estimate = lead.estimate;
  if (estimating || ["won", "lost", "spam"].includes(lead.status)) return null;
  const waiting = estimate ? estimate.status === "pending_review" || estimate.status === "draft" : lead.status === "needs_review";
  if (!waiting) return null;
  const hasPrice = priced(estimate);
  const reasons = estimate?.reviewReasons ?? [];

  return (
    <section aria-labelledby="review-title" className="rounded-(--radius-card) border border-warn/30 bg-warn-soft p-5">
      <div className="flex items-start gap-3">
        <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 id="review-title" className="text-base font-bold text-ink">
            {hasPrice ? "This estimate is waiting for you" : "This request needs your prices"}
          </h2>
          <p className="mt-0.5 text-[15px] text-ink-2">
            {hasPrice ? "Check it, change anything you need, then send it. The customer has not seen a price yet." : "No price was given to the customer. Add your line items and send the estimate."}
          </p>
          {reasons.length ? (
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-ink-2">
              {reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            {hasPrice ? (
              <>
                <Button onClick={openSend} icon={<Send className="size-4" aria-hidden="true" />}>
                  Review and send
                </Button>
                <Button variant="secondary" onClick={openEditor} icon={<Pencil className="size-4" aria-hidden="true" />}>
                  Edit first
                </Button>
              </>
            ) : (
              <Button onClick={openEditor} icon={<Pencil className="size-4" aria-hidden="true" />}>
                Add your prices
              </Button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <h4 className="text-sm font-bold text-ink">{title}</h4>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[15px] text-ink-2">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

const SOURCE_LABELS: Record<LeadEstimate["source"], string> = {
  manual: "written by you",
  rules: "prepared from your price book",
  ai: "prepared from your price book and the request",
};

function quantityText(quantity: number, unitLabel: string): string {
  const unit = unitLabel.replace(/^per\s+/i, "").trim();
  return unit && unit !== "job" ? `${quantity.toLocaleString("en-US")} ${unit}` : quantity === 1 ? "" : `× ${quantity.toLocaleString("en-US")}`;
}

function EstimateBody({ estimate }: { estimate: LeadEstimate }) {
  return (
    <div className="space-y-5">
      {estimate.tiers.length ? (
        <div>
          <h4 className="text-sm font-bold text-ink">Options offered</h4>
          <ul className="mt-2 grid gap-2 sm:grid-cols-3">
            {estimate.tiers.map((tier) => (
              <li key={tier.key} className={cn("rounded-(--radius-control) border px-3.5 py-2.5", tier.selected ? "border-ink/30 bg-sunken" : "border-line")}>
                <p className="text-sm font-semibold text-ink">{tier.label}</p>
                <p className="tabular text-[15px] font-bold text-ink">{formatRange(tier.totalLowCents, tier.totalHighCents)}</p>
                {tier.selected ? <p className="text-xs font-medium text-muted">Their choice on the form</p> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {estimate.lineItems.length ? (
        <div>
          <h4 className="text-sm font-bold text-ink">Line items</h4>
          <ul className="mt-1 divide-y divide-line">
            {estimate.lineItems.map((item) => {
              const qty = quantityText(item.quantity, item.unitLabel);
              return (
                <li key={item.id} className="flex items-start justify-between gap-4 py-2.5">
                  <div className="min-w-0">
                    <p className="text-[15px] font-semibold text-ink">{item.name}</p>
                    <p className="text-sm text-muted">
                      {qty ? `${qty} at ` : ""}
                      {formatRange(item.unitLowCents, item.unitHighCents)}
                      {item.unitLabel && qty ? ` ${item.unitLabel}` : ""}
                      {item.basis === "price_book" ? " · price book" : ""}
                    </p>
                    {item.description ? <p className="mt-0.5 text-sm text-ink-2">{item.description}</p> : null}
                  </div>
                  <p className="tabular shrink-0 text-right text-[15px] font-semibold whitespace-nowrap text-ink">{formatRange(item.totalLowCents, item.totalHighCents)}</p>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {estimate.summary ? (
        <div>
          <h4 className="text-sm font-bold text-ink">Message to the customer</h4>
          <p className="mt-1 whitespace-pre-line text-[15px] leading-relaxed text-ink-2">{estimate.summary}</p>
        </div>
      ) : null}

      <div className="grid gap-5 sm:grid-cols-2">
        <List title="Included" items={estimate.included} />
        <List title="Can change the price" items={estimate.canChange} />
        <List title="Based on" items={estimate.assumptions} />
      </div>

      <dl className="grid gap-x-6 gap-y-3 text-[15px] sm:grid-cols-2">
        {estimate.timeline ? (
          <div>
            <dt className="text-sm font-bold text-ink">Timeline</dt>
            <dd className="text-ink-2">{estimate.timeline}</dd>
          </div>
        ) : null}
        {estimate.validUntilLabel ? (
          <div>
            <dt className="text-sm font-bold text-ink">Valid until</dt>
            <dd className="text-ink-2">{estimate.validUntilLabel}</dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
}

function SentLine({ estimate }: { estimate: LeadEstimate }) {
  if (estimate.status !== "sent") return null;
  return (
    <p className="text-sm text-ink-2">
      Sent {estimate.sentLabel}.{" "}
      {estimate.firstViewedLabel ? (
        <span className="font-semibold text-ok">
          Opened {estimate.viewCount === 1 ? "once" : `${estimate.viewCount} times`}, first on {estimate.firstViewedLabel}.
        </span>
      ) : (
        <span>Not opened yet.</span>
      )}
    </p>
  );
}

export function EstimateCard() {
  const { lead, estimating, openEditor, openSend, openRecalculate } = useWorkspace();
  const estimate = lead.estimate;
  const closed = ["won", "lost", "spam"].includes(lead.status);
  const canRecalculate = !closed && lead.status !== "booked";
  const statusBadge =
    estimate?.status === "sent" ? <Badge tone="ok">Sent</Badge> : estimate ? <Badge tone="warn">Not sent yet</Badge> : null;

  if (estimating) {
    return (
      <Card id="estimate">
        <CardHeader title="Online estimate" />
        <CardBody>
          <div role="status" aria-live="polite" className="flex items-center gap-3 text-[15px] text-ink-2">
            <Spinner className="size-5 text-(--brand)" />
            Preparing a new estimate. This usually takes a few seconds.
          </div>
        </CardBody>
      </Card>
    );
  }

  return (
    <Card id="estimate" className="scroll-mt-20">
      <CardHeader
        title="Online estimate"
        description={estimate ? `Version ${estimate.version}, ${SOURCE_LABELS[estimate.source]}` : undefined}
        action={statusBadge}
      />
      <CardBody className="space-y-5">
        {!estimate ? (
          <EmptyState title="No estimate yet" action={closed ? undefined : <Button onClick={openEditor} icon={<Pencil className="size-4" aria-hidden="true" />}>Write the estimate</Button>}>
            Write one from your own line items, and the customer gets it as an online estimate.
          </EmptyState>
        ) : (
          <>
            <div className="space-y-1">
              {priced(estimate) ? (
                <p className="tabular text-3xl font-extrabold tracking-tight text-ink">{formatRange(estimate.lowCents, estimate.highCents)}</p>
              ) : (
                <p className="text-xl font-bold text-ink">No price yet</p>
              )}
              <p className="text-sm text-muted">
                {priced(estimate)
                  ? "Shown to the customer as an online estimate, confirmed after a visit."
                  : "This request does not match your price book, so it needs your line items before it can be sent."}
                {estimate.ballpark ? " The range is wide, so the customer sees it as a rough figure." : ""}
              </p>
              <SentLine estimate={estimate} />
            </div>
            <EstimateBody estimate={estimate} />
          </>
        )}

        <div className="flex flex-col gap-2 border-t border-line pt-4 sm:flex-row sm:flex-wrap sm:items-center">
          {estimate && estimate.status !== "sent" && priced(estimate) && lead.status !== "spam" ? (
            <Button onClick={openSend} icon={<Send className="size-4" aria-hidden="true" />}>
              Send to customer
            </Button>
          ) : null}
          {lead.status !== "spam" && estimate ? (
            <Button variant={priced(estimate) ? "secondary" : "primary"} onClick={openEditor} icon={<Pencil className="size-4" aria-hidden="true" />}>
              {priced(estimate) ? "Edit" : "Add your prices"}
            </Button>
          ) : null}
          {canRecalculate ? (
            <Button variant="ghost" onClick={openRecalculate} icon={<RefreshCw className="size-4" aria-hidden="true" />}>
              Recalculate automatically
            </Button>
          ) : null}
          <a href={lead.estimatePath} target="_blank" rel="noreferrer" className={buttonClass({ variant: "ghost", className: "sm:ml-auto" })}>
            <ExternalLink className="size-4" aria-hidden="true" />
            See what the customer sees
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </div>
      </CardBody>
    </Card>
  );
}
