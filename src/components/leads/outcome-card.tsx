"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Ban, RotateCcw, ThumbsDown, Trophy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { useApiForm } from "@/components/ui/use-api-form";
import { LOST_REASONS, type LeadDetail, type LostReason, type OutcomeInput } from "@/lib/dto/leads";
import { formatMoney, formatRange } from "@/lib/format";

type Props = Pick<LeadDetail, "id" | "name" | "status" | "wonValueCents" | "lostReason"> & { range: { lowCents: number; highCents: number } | null };

const WON_FIELDS = ["outcome.valueDollars"] as const;
const LOST_FIELDS = ["outcome.reason", "outcome.note"] as const;
const NO_FIELDS = [] as const;

/** Won, lost, not a real request, and back again. */
export function OutcomeCard({ id, name, status, wonValueCents, lostReason, range }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [dialog, setDialog] = useState<"won" | "lost" | "spam" | null>(null);
  const won = useApiForm(WON_FIELDS);
  const lost = useApiForm(LOST_FIELDS);
  const reopen = useApiForm(NO_FIELDS);
  const spam = useApiForm(NO_FIELDS);

  async function change(form: typeof reopen, outcome: OutcomeInput, done: string) {
    const result = await form.submit(`/api/app/leads/${id}`, { outcome }, { method: "PATCH" });
    if (!result) return false;
    setDialog(null);
    toast.success(done);
    router.refresh();
    return true;
  }

  async function onWon(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = String(new FormData(event.currentTarget).get("value") ?? "").replace(/[$,\s]/g, "");
    await change(won, { kind: "won", valueDollars: raw ? Number(raw) : Number.NaN }, "Marked as won");
  }

  async function onLost(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const note = String(data.get("note") ?? "").trim();
    await change(lost, { kind: "lost", reason: String(data.get("reason")) as LostReason, ...(note ? { note } : {}) }, "Marked as lost");
  }

  const closed = status === "won" || status === "lost" || status === "spam";

  return (
    <Card>
      <CardHeader title="Outcome" description={closed ? undefined : "Record how it ends. Follow-up emails stop when you do."} />
      <CardBody className="space-y-3">
        {reopen.error ? <Notice tone="danger">{reopen.error}</Notice> : null}
        {status === "won" ? (
          <div className="flex items-center gap-3">
            <Trophy className="size-5 text-ok" aria-hidden="true" />
            <p className="text-[15px] font-semibold text-ink">
              Won{wonValueCents ? <span className="tabular">: {formatMoney(wonValueCents)} job</span> : null}
            </p>
          </div>
        ) : status === "lost" ? (
          <div>
            <p className="text-[15px] font-semibold text-ink">Lost</p>
            {lostReason ? <p className="text-sm text-ink-2">{lostReason}</p> : null}
          </div>
        ) : status === "spam" ? (
          <p className="text-[15px] text-ink-2">Marked as not a real request. It is left out of your lists and numbers.</p>
        ) : null}

        {closed ? (
          <div className="flex flex-wrap gap-2">
            {status === "won" ? (
              <Button variant="secondary" onClick={() => setDialog("won")}>
                Change job value
              </Button>
            ) : null}
            <Button variant="secondary" loading={reopen.pending} onClick={() => change(reopen, { kind: "reopen" }, "Request reopened")} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
              Reopen
            </Button>
          </div>
        ) : (
          <div className="grid gap-2">
            <Button variant="secondary" full onClick={() => setDialog("won")} icon={<Trophy className="size-4" aria-hidden="true" />}>
              Mark as won
            </Button>
            <Button variant="secondary" full onClick={() => setDialog("lost")} icon={<ThumbsDown className="size-4" aria-hidden="true" />}>
              Mark as lost
            </Button>
            <Button variant="ghost" full onClick={() => setDialog("spam")} icon={<Ban className="size-4" aria-hidden="true" />}>
              Not a real request
            </Button>
          </div>
        )}
      </CardBody>

      <Dialog open={dialog === "won"} onClose={() => setDialog(null)} title={status === "won" ? "Change the job value" : `You got the job from ${name}`} size="sm">
        <form onSubmit={onWon} noValidate className="space-y-4">
          {won.error ? <Notice tone="danger">{won.error}</Notice> : null}
          <Field
            label="Job value"
            htmlFor="won-value"
            error={won.fieldError("outcome.valueDollars")}
            hint={range ? `The price the customer agreed to. Your estimate was ${formatRange(range.lowCents, range.highCents)}.` : "The price the customer agreed to."}
          >
            <div className="relative">
              <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true">
                $
              </span>
              <Input
                id="won-value"
                name="value"
                inputMode="decimal"
                autoFocus
                defaultValue={wonValueCents ? String(wonValueCents / 100) : ""}
                className="pl-7"
                invalid={Boolean(won.fieldError("outcome.valueDollars"))}
              />
            </div>
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDialog(null)} disabled={won.pending}>
              Cancel
            </Button>
            <Button type="submit" loading={won.pending}>
              {status === "won" ? "Save" : "Mark as won"}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog open={dialog === "lost"} onClose={() => setDialog(null)} title="Mark as lost" description="Knowing why helps you price the next one." size="sm">
        <form onSubmit={onLost} noValidate className="space-y-4">
          {lost.error ? <Notice tone="danger">{lost.error}</Notice> : null}
          <Field label="Reason" htmlFor="lost-reason" error={lost.fieldError("outcome.reason")}>
            <Select id="lost-reason" name="reason" defaultValue={LOST_REASONS[0]}>
              {LOST_REASONS.map((reason) => (
                <option key={reason} value={reason}>
                  {reason}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Note" optional htmlFor="lost-note" error={lost.fieldError("outcome.note")}>
            <Textarea id="lost-note" name="note" rows={3} maxLength={500} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDialog(null)} disabled={lost.pending}>
              Cancel
            </Button>
            <Button type="submit" loading={lost.pending}>
              Mark as lost
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={dialog === "spam"}
        onClose={() => setDialog(null)}
        title="Not a real request?"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDialog(null)} disabled={spam.pending}>
              Cancel
            </Button>
            <Button variant="danger" loading={spam.pending} onClick={() => change(spam, { kind: "spam" }, "Marked as not a real request")}>
              Mark as not real
            </Button>
          </>
        }
      >
        <p className="text-[15px] leading-relaxed text-ink-2">It leaves your lists and numbers, and no more follow-up emails go out. You can find it under All and reopen it.</p>
        {spam.error ? <Notice tone="danger" className="mt-3">{spam.error}</Notice> : null}
      </Dialog>
    </Card>
  );
}
