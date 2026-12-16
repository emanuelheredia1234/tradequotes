"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { CalendarClock, CheckCircle2, RotateCcw, UserX, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { useApiForm } from "@/components/ui/use-api-form";
import type { SlotDto } from "@/lib/api";
import { BOOKING_LIMITS, type Appointment, type BookingAction, type BookingActionResult } from "@/lib/dto/bookings";
import { firstName } from "@/lib/format";
import { SlotPicker, stillOpen, useOpenSlots } from "./slot-picker";

const NO_FIELDS = [] as const;
const RESCHEDULE_FIELDS = ["start"] as const;
const CANCEL_FIELDS = ["reason"] as const;

type Quick = "complete" | "no_show" | "undo";

const DONE_MESSAGES: Record<Quick, string> = {
  complete: "Marked as done",
  no_show: "Marked as a no-show",
  undo: "Back to confirmed",
};

/** For a mark someone else (or a second tap) had already made. */
const UNCHANGED_MESSAGES: Record<Quick, string> = {
  complete: "It was already marked as done",
  no_show: "It was already marked as a no-show",
  undo: "It was already back to confirmed",
};

/**
 * What can be done to one appointment from where it is shown: mark how the
 * visit went once its day has come, move it, cancel it, or undo a mark made by
 * mistake. Every change refreshes the page so it shows what the server holds.
 */
export function AppointmentActions({ appointment, className }: { appointment: Appointment; className?: string }) {
  const router = useRouter();
  const toast = useToast();
  const quick = useApiForm<BookingActionResult>(NO_FIELDS);
  const [running, setRunning] = useState<Quick | null>(null);
  const [dialog, setDialog] = useState<"reschedule" | "cancel" | null>(null);
  const path = `/api/app/bookings/${appointment.id}`;

  async function run(action: Quick) {
    setRunning(action);
    const body: BookingAction = { action };
    const result = await quick.submit(path, body, { method: "PATCH" });
    setRunning(null);
    // A failure usually means the appointment changed elsewhere; the refresh shows what it is now beside the message.
    if (result) toast.success(result.changed ? DONE_MESSAGES[action] : UNCHANGED_MESSAGES[action]);
    router.refresh();
  }

  if (appointment.status === "canceled") return null;
  const busy = quick.pending;

  return (
    <div className={className}>
      {quick.error ? (
        <Notice tone="danger" className="mb-3">
          {quick.error}
        </Notice>
      ) : null}
      {appointment.status === "confirmed" ? (
        <div className="flex flex-wrap gap-2">
          {appointment.started ? (
            <>
              <Button variant="secondary" loading={running === "complete"} disabled={busy} onClick={() => run("complete")} icon={<CheckCircle2 className="size-4" aria-hidden="true" />}>
                Mark done
              </Button>
              <Button variant="secondary" loading={running === "no_show"} disabled={busy} onClick={() => run("no_show")} icon={<UserX className="size-4" aria-hidden="true" />}>
                No-show
              </Button>
            </>
          ) : null}
          <Button variant="secondary" disabled={busy} onClick={() => setDialog("reschedule")} icon={<CalendarClock className="size-4" aria-hidden="true" />}>
            Reschedule
          </Button>
{appointment.passed ? null : (
                      <Button variant="ghost" disabled={busy} onClick={() => setDialog("cancel")} icon={<XCircle className="size-4" aria-hidden="true" />} className="text-danger hover:bg-danger-soft">
            Cancel
          </Button>
          )}
        </div>
      ) : (
        <Button variant="secondary" loading={running === "undo"} disabled={busy} onClick={() => run("undo")} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
          Undo {appointment.status === "completed" ? "done" : "no-show"}
        </Button>
      )}

      <RescheduleDialog appointment={appointment} open={dialog === "reschedule"} onClose={() => setDialog(null)} />
      <CancelDialog appointment={appointment} open={dialog === "cancel"} onClose={() => setDialog(null)} />
    </div>
  );
}

function RescheduleDialog({ appointment, open, onClose }: { appointment: Appointment; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const form = useApiForm<BookingActionResult>(RESCHEDULE_FIELDS);
  const slots = useOpenSlots(open, appointment.id);
  const [picked, setPicked] = useState<SlotDto | null>(null);
  const customer = firstName(appointment.customerName) || appointment.customerName;
  const unchanged = picked?.start === appointment.start;

  async function save() {
    if (!picked) return;
    const body: BookingAction = { action: "reschedule", start: picked.start };
    const result = await form.submit(`/api/app/bookings/${appointment.id}`, body, { method: "PATCH" });
    if (!result) {
      // The window may have just been taken: show what is open now, keeping the choice if it is still there.
      const fresh = await slots.reload();
      if (!picked || !stillOpen(fresh, picked.start)) setPicked(null);
      router.refresh();
      return;
    }
    toast.success(`Moved to ${result.appointment.dayLabel} · ${result.appointment.timeLabel}. ${customer} gets an email.`);
    setPicked(null);
    onClose();
    router.refresh();
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={`Move ${appointment.customerName}'s appointment`}
      description={`Now ${appointment.dayLabel} · ${appointment.timeLabel}. ${customer} gets an email with the new time.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={form.pending}>
            Keep the current time
          </Button>
          <Button onClick={save} loading={form.pending} disabled={!picked || unchanged}>
            {picked && !unchanged ? `Move to ${picked.dayLabel.split(", ")[0]} ${picked.timeLabel}` : "Choose a new time"}
          </Button>
        </>
      }
    >
      <div aria-live="polite">{form.error || form.fieldError("start") ? <Notice tone="danger" className="mb-4">{form.error ?? form.fieldError("start")}</Notice> : null}</div>
      <SlotPicker state={slots.state} reload={slots.reload} value={picked?.start ?? null} onChange={setPicked} emptyText="There are no open times in your booking hours. Change your hours in Settings, or cancel and book another time." />
    </Dialog>
  );
}

function CancelDialog({ appointment, open, onClose }: { appointment: Appointment; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const form = useApiForm<BookingActionResult>(CANCEL_FIELDS);
  const customer = firstName(appointment.customerName) || appointment.customerName;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "").trim();
    const body: BookingAction = { action: "cancel", ...(reason ? { reason } : {}) };
    const result = await form.submit(`/api/app/bookings/${appointment.id}`, body, { method: "PATCH" });
    if (!result) {
      router.refresh();
      return;
    }
    toast.success(result.changed ? `Canceled. ${customer} gets an email.` : "It was already canceled. No second email was sent.");
    onClose();
    router.refresh();
  }

  return (
    <Dialog open={open} onClose={onClose} size="sm" title="Cancel this appointment?" description={`${appointment.customerName}, ${appointment.dayLabel} · ${appointment.timeLabel}`}>
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <p className="text-[15px] leading-relaxed text-ink-2">
          {customer} gets an email saying you had to cancel, with a link to pick a new time. The time opens up for other customers.
        </p>
        {form.error ? <Notice tone="danger">{form.error}</Notice> : null}
        <Field label="Reason" optional htmlFor={`cancel-reason-${appointment.id}`} error={form.fieldError("reason")} hint="For your records, shown with the appointment. It is not in the email, so call or reply to the customer to explain.">
          <Textarea id={`cancel-reason-${appointment.id}`} name="reason" rows={3} maxLength={BOOKING_LIMITS.reason} invalid={Boolean(form.fieldError("reason"))} />
        </Field>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={form.pending}>
            Keep it
          </Button>
          <Button type="submit" variant="danger" loading={form.pending}>
            Cancel appointment
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
