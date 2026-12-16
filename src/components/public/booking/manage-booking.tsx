"use client";

import { CalendarPlus, CalendarX2, CheckCircle2, Clock } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { BookingDto, SlotDto } from "@/lib/api";
import { ApiError, api, errorText } from "@/lib/client/api";
import { BOOKING_STATUS } from "@/lib/labels";
import { Button, buttonClass } from "@/components/ui/button";
import { Badge, Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Textarea } from "@/components/ui/field";
import { BookingFacts } from "./booking-summary";
import { AllSlotsLoader, useAllSlots } from "./slot-chooser";

interface Props {
  token: string;
  initial: BookingDto;
  label: string;
  ownerName: string;
  estimatePath: string;
  /** "Times are Eastern time", shown with the booked window. */
  timezoneNote: string;
}

/** Reschedule or cancel an appointment from the link in the confirmation email. */
export function ManageBooking({ token, initial, label, ownerName, estimatePath, timezoneNote }: Props) {
  const [booking, setBooking] = useState(initial);
  const [mode, setMode] = useState<"view" | "reschedule">("view");
  const [picked, setPicked] = useState<SlotDto | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "warn" | "danger"; text: string } | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [cancelError, setCancelError] = useState<string | null>(null);
  const slots = useAllSlots(`/api/public/bookings/${token}`);

  // The current window is listed too (it is free for this booking); picking it changes nothing.
  const pickedCurrent = picked?.start === booking.start;

  async function reschedule() {
    if (!picked || pickedCurrent || pending) return;
    setPending(true);
    setNotice(null);
    try {
      const result = await api<{ booking: BookingDto }>(`/api/public/bookings/${token}/reschedule`, { body: { start: picked.start } });
      setBooking(result.booking);
      setMode("view");
      setPicked(null);
      setNotice({ tone: "ok", text: `Done. Your ${label.toLowerCase()} is now ${result.booking.whenLabel}. We emailed you the new time.` });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setPicked(null);
        setNotice({ tone: "warn", text: "That time was just taken. Here are the times still open." });
        void slots.load();
      } else if (err instanceof ApiError && err.status === 410) {
        setNotice({ tone: "danger", text: err.message });
        setMode("view");
      } else {
        setNotice({ tone: "danger", text: `${errorText(err)} Your appointment has not changed.` });
      }
    } finally {
      setPending(false);
    }
  }

  async function cancel() {
    if (pending) return;
    setPending(true);
    setCancelError(null);
    try {
      const result = await api<{ booking: BookingDto }>(`/api/public/bookings/${token}/cancel`, { body: reason.trim() ? { reason: reason.trim() } : {} });
      setBooking(result.booking);
      setCancelOpen(false);
      setMode("view");
      setNotice(null);
    } catch (err) {
      setCancelError(`${errorText(err)} Your appointment is still booked.`);
    } finally {
      setPending(false);
    }
  }

  if (booking.status === "canceled") {
    return (
      <div role="status">
        <div className="flex items-center gap-2.5">
          <CalendarX2 className="size-6 shrink-0 text-muted" aria-hidden="true" />
          <h2 className="text-lg font-bold text-ink">This {label.toLowerCase()} is canceled</h2>
        </div>
        <p className="mt-1.5 text-[15px] text-muted">
          It was for {booking.whenLabel}. {ownerName} has been told. If you would still like a visit, pick a new time from your estimate.
        </p>
        <Link href={estimatePath} className={buttonClass({ size: "lg", full: true, className: "mt-5" })}>
          Pick a new time
        </Link>
      </div>
    );
  }

  if (booking.status !== "confirmed") {
    const status = BOOKING_STATUS[booking.status];
    return (
      <div>
        <Badge tone={status.tone}>{status.label}</Badge>
        <BookingFacts booking={booking} timezoneNote={timezoneNote} className="mt-4 rounded-(--radius-control) bg-sunken p-4" />
        <p className="mt-4 text-[15px] text-muted">This appointment has passed and can no longer be changed online.</p>
        <Link href={estimatePath} className="mt-3 inline-flex h-11 items-center text-[15px] font-semibold text-(--brand-ink) underline-offset-4 hover:underline">
          See your estimate
        </Link>
      </div>
    );
  }

  return (
    <div>
      {notice ? (
        <Notice tone={notice.tone} className="mb-4">
          {notice.text}
        </Notice>
      ) : null}

      {mode === "view" ? (
        <>
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="size-6 shrink-0 text-ok" aria-hidden="true" />
            <h2 className="text-lg font-bold text-ink">{label} booked</h2>
          </div>
          <BookingFacts booking={booking} timezoneNote={timezoneNote} className="mt-4 rounded-(--radius-control) bg-sunken p-4" />
          <a href={booking.googleCalendarUrl} rel="noopener" className="mt-3 inline-flex h-11 items-center gap-2 text-[15px] font-semibold text-(--brand-ink) underline-offset-4 hover:underline">
            <CalendarPlus className="size-4" aria-hidden="true" />
            Add to Google Calendar
          </a>
          <div className="mt-5 grid gap-2.5 sm:grid-cols-2">
            <Button size="lg" full onClick={() => setMode("reschedule")}>
              Change the time
            </Button>
            <Button size="lg" variant="secondary" full onClick={() => setCancelOpen(true)}>
              Cancel appointment
            </Button>
          </div>
        </>
      ) : (
        <>
          <h2 className="text-lg font-bold text-ink">Pick a new time</h2>
          <p className="mt-1 mb-4 flex items-center gap-1.5 text-[15px] text-muted">
            <Clock className="size-4 shrink-0" aria-hidden="true" />
            Now: {booking.whenLabel}
          </p>
          <AllSlotsLoader state={slots} selected={picked?.start ?? null} onPick={setPicked} currentStart={booking.start} />
          <div className="sticky bottom-0 -mx-5 mt-5 grid gap-2.5 border-t border-line bg-surface/95 px-5 pt-3 pb-1 backdrop-blur safe-bottom sm:static sm:mx-0 sm:grid-cols-2 sm:border-0 sm:bg-transparent sm:px-0">
            <Button size="lg" full disabled={!picked || pickedCurrent} loading={pending} onClick={() => void reschedule()}>
              {!picked ? "Choose a time" : pickedCurrent ? "That is your current time" : `Move to ${picked.dayLabel}`}
            </Button>
            <Button
              size="lg"
              variant="ghost"
              full
              disabled={pending}
              onClick={() => {
                setMode("view");
                setPicked(null);
                setNotice(null);
              }}
            >
              Keep the current time
            </Button>
          </div>
        </>
      )}

      <Dialog
        open={cancelOpen}
        onClose={() => (pending ? undefined : setCancelOpen(false))}
        title={`Cancel your ${label.toLowerCase()}?`}
        description={booking.whenLabel}
        size="sm"
        footer={
          <>
            <Button variant="ghost" disabled={pending} onClick={() => setCancelOpen(false)}>
              Keep it
            </Button>
            <Button variant="danger" loading={pending} onClick={() => void cancel()}>
              Cancel appointment
            </Button>
          </>
        }
      >
        <p className="mb-4 text-[15px] text-ink-2">The time is freed for someone else and {ownerName} is told. You can book again from your estimate later.</p>
        <Field label="Reason" htmlFor="cancel-reason" optional hint={`Helps ${ownerName}, for example “found someone else” or “need a later date”.`}>
          <Textarea id="cancel-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {cancelError ? (
          <Notice tone="danger" className="mt-3">
            {cancelError}
          </Notice>
        ) : null}
      </Dialog>
    </div>
  );
}
