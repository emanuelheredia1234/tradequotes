"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { CalendarPlus, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { useApiForm } from "@/components/ui/use-api-form";
import type { SlotDto } from "@/lib/api";
import { BOOKING_LIMITS, CUSTOM_LENGTHS, type BookableLead, type BookingFormContext, type BookingTime, type CreateBookingRequest, type CreateBookingResult, type Overlap } from "@/lib/dto/bookings";
import { firstName } from "@/lib/format";
import { SlotPicker, stillOpen, useOpenSlots } from "./slot-picker";

const FIELDS = ["leadId", "time.start", "time.date", "time.time", "time.minutes", "address", "phone", "note"] as const;

type Mode = "open" | "custom";

interface Props {
  open: boolean;
  onClose: () => void;
  /** The requests to choose from; with exactly one, it is booked without asking. */
  leads: BookableLead[];
  context: BookingFormContext;
}

/**
 * Books a visit or job start for a customer: one of the open windows, or a
 * time of the contractor's own. A time of their own may overlap another
 * appointment, but only after the contractor has seen which one.
 */
export function BookDialog({ open, onClose, leads, context }: Props) {
  const router = useRouter();
  const toast = useToast();
  const form = useApiForm<CreateBookingResult>(FIELDS);
  const [leadId, setLeadId] = useState(leads.length === 1 ? leads[0].id : "");
  const [mode, setMode] = useState<Mode>(context.bookingEnabled ? "open" : "custom");
  const [slot, setSlot] = useState<SlotDto | null>(null);
  const [overlaps, setOverlaps] = useState<Overlap[] | null>(null);
  const slots = useOpenSlots(open && mode === "open");
  const lead = leads.find((l) => l.id === leadId) ?? null;
  const single = leads.length === 1;

  function close() {
    setOverlaps(null);
    setSlot(null);
    onClose();
  }

  function timeFrom(data: FormData): BookingTime | null {
    if (mode === "open") return slot ? { type: "slot", start: slot.start } : null;
    return { type: "custom", date: String(data.get("date") ?? ""), time: String(data.get("time") ?? ""), minutes: Number(data.get("minutes")) };
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const allowOverlap = submitter instanceof HTMLButtonElement && submitter.value === "anyway";
    const data = new FormData(event.currentTarget);
    const time = timeFrom(data);
    if (!lead || !time) return;
    const phone = String(data.get("phone") ?? "").trim();
    const note = String(data.get("note") ?? "").trim();
    const body: CreateBookingRequest = { leadId: lead.id, time, address: String(data.get("address") ?? ""), ...(phone ? { phone } : {}), ...(note ? { note } : {}), ...(allowOverlap ? { allowOverlap } : {}) };
    const result = await form.submit("/api/app/bookings", body);
    // The button sits in the footer, so the message it leads to may be scrolled out of sight: show the first field
    // to fix, or the message under the form.
    if (!result || result.status === "overlap") {
      requestAnimationFrame(() => {
        const target = document.querySelector<HTMLElement>('#book-form [aria-invalid="true"]') ?? document.getElementById("book-messages");
        target?.scrollIntoView({ block: "center", behavior: "smooth" });
      });
    }
    if (!result) {
      if (mode === "open" && slot) {
        // A window taken a moment ago disappears from the list; a failure for any other reason (a missing phone
        // number) keeps the window the contractor picked.
        const fresh = await slots.reload();
        if (!stillOpen(fresh, slot.start)) setSlot(null);
      }
      return;
    }
    if (result.status === "overlap") {
      setOverlaps(result.overlaps);
      return;
    }
    const booked = result.appointment;
    toast.success(`Booked ${booked.dayLabel} · ${booked.timeLabel}. ${firstName(booked.customerName)} gets a confirmation email.`);
    close();
    router.refresh();
  }

  if (!leads.length) {
    return (
      <Dialog open={open} onClose={close} title="Add an appointment" size="sm">
        <p className="text-[15px] leading-relaxed text-ink-2">There are no open requests to book a time for. Appointments are made for a customer who sent a quote request.</p>
        <Link href="/app/leads" className="mt-4 inline-flex min-h-11 items-center text-[15px] font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">
          Go to your leads
        </Link>
      </Dialog>
    );
  }

  const customError = form.fieldError("time.date") ?? form.fieldError("time.time") ?? form.fieldError("time.minutes");
  const ready = Boolean(lead) && (mode === "custom" || slot !== null);

  return (
    <Dialog
      open={open}
      onClose={close}
      size="lg"
      title={single ? `Book a time with ${leads[0].name}` : "Add an appointment"}
      description={single ? `${leads[0].kindLabel} for ${leads[0].serviceName}` : "For one of your open requests. The customer gets a confirmation email with a calendar file."}
      // In the footer so the button stays in reach while the form scrolls on a phone.
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={form.pending}>
            Cancel
          </Button>
          {overlaps ? (
            <Button type="submit" form="book-form" value="anyway" loading={form.pending} icon={<CalendarPlus className="size-4" aria-hidden="true" />}>
              Book anyway
            </Button>
          ) : (
            <Button type="submit" form="book-form" loading={form.pending} disabled={!ready} icon={<CalendarPlus className="size-4" aria-hidden="true" />}>
              {mode === "open" && slot ? `Book ${slot.dayLabel.split(", ")[0]} ${slot.timeLabel}` : "Book appointment"}
            </Button>
          )}
        </>
      }
    >
      <form id="book-form" onSubmit={onSubmit} noValidate className="space-y-6">
        {single ? null : (
          <Field label="Customer" htmlFor="book-lead" error={form.fieldError("leadId")}>
            <Select
              id="book-lead"
              value={leadId}
              onChange={(event) => {
                setLeadId(event.target.value);
                setOverlaps(null);
              }}
              required
            >
              <option value="" disabled>
                Choose a request
              </option>
              {leads.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}: {l.serviceName} · {l.receivedLabel}
                </option>
              ))}
            </Select>
          </Field>
        )}

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-ink">When</legend>
          <Segmented<Mode>
            label="Kind of time"
            value={mode}
            onChange={(next) => {
              setMode(next);
              setOverlaps(null);
            }}
            options={[
              { value: "open", label: "Open times" },
              { value: "custom", label: "Another time" },
            ]}
          />
          {mode === "open" ? (
            context.bookingEnabled ? (
              <>
                {form.fieldError("time.start") ? <Notice tone="danger">{form.fieldError("time.start")}</Notice> : null}
                <SlotPicker state={slots.state} reload={slots.reload} value={slot?.start ?? null} onChange={setSlot} emptyText="There are no open times in your booking hours. Choose Another time to type one in." />
              </>
            ) : (
              <Notice tone="info">
                Online booking is off, so no open times are offered. Choose Another time, or{" "}
                <Link href="/app/settings/booking" className="font-semibold underline underline-offset-2">
                  turn booking on in Settings
                </Link>
                .
              </Notice>
            )
          ) : (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1.2fr]">
                <Field label="Day" htmlFor="book-date" error={form.fieldError("time.date")}>
                  <Input id="book-date" name="date" type="date" min={context.today} defaultValue={context.today} required invalid={Boolean(form.fieldError("time.date"))} onChange={() => setOverlaps(null)} />
                </Field>
                <Field label="Starts at" htmlFor="book-time" error={form.fieldError("time.time")}>
                  <Input id="book-time" name="time" type="time" step={900} defaultValue="09:00" required invalid={Boolean(form.fieldError("time.time"))} onChange={() => setOverlaps(null)} />
                </Field>
                <Field label="Takes" htmlFor="book-minutes" error={form.fieldError("time.minutes")}>
                  <Select id="book-minutes" name="minutes" defaultValue="120" onChange={() => setOverlaps(null)}>
                    {CUSTOM_LENGTHS.map((length) => (
                      <option key={length.minutes} value={length.minutes}>
                        {length.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              {customError ? null : <p className="text-xs text-muted">{context.timezoneLabel}. Booking hours and limits do not apply to a time you type in.</p>}
            </div>
          )}
        </fieldset>

        {/* Keyed by request so switching customer refills the fields with that customer's details. */}
        <fieldset key={leadId} className="space-y-4">
          <legend className="sr-only">Visit details</legend>
          <Field label="Address" htmlFor="book-address" error={form.fieldError("address")} hint={lead && !lead.address && lead.postalCode ? `Street, town and ZIP. The customer gave ZIP ${lead.postalCode}.` : undefined}>
            <Input id="book-address" name="address" autoComplete="off" defaultValue={lead?.address ?? ""} maxLength={BOOKING_LIMITS.address} required invalid={Boolean(form.fieldError("address"))} />
          </Field>
          <Field label="Customer's phone" optional={!context.requirePhone || mode === "custom"} htmlFor="book-phone" error={form.fieldError("phone")}>
            <Input id="book-phone" name="phone" type="tel" inputMode="tel" autoComplete="off" defaultValue={lead?.phone ?? ""} maxLength={BOOKING_LIMITS.phone} invalid={Boolean(form.fieldError("phone"))} />
          </Field>
          <Field label="Note for the visit" optional htmlFor="book-note" error={form.fieldError("note")} hint="Gate codes, parking, what to bring. Shown on the appointment and in your calendar.">
            <Textarea id="book-note" name="note" rows={2} maxLength={BOOKING_LIMITS.note} invalid={Boolean(form.fieldError("note"))} />
          </Field>
        </fieldset>

        <div id="book-messages" aria-live="polite" className="space-y-3">
          {form.error ? <Notice tone="danger">{form.error}</Notice> : null}
          {overlaps ? (
            <Notice tone="warn" title={overlaps.length === 1 ? "This overlaps another appointment" : `This overlaps ${overlaps.length} appointments`}>
              <ul className="mt-1 space-y-0.5">
                {overlaps.map((o) => (
                  <li key={`${o.customerName}-${o.whenLabel}`} className="flex items-start gap-1.5">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <span>
                      {o.customerName}, {o.whenLabel}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-1.5">Book it anyway if you can be at both, or choose another time.</p>
            </Notice>
          ) : null}
        </div>

      </form>
    </Dialog>
  );
}

/** "Add appointment" on the Jobs screen and "Book a visit" on a request. */
export function BookButton({ leads, context, label, variant = "primary", full }: { leads: BookableLead[]; context: BookingFormContext; label: string; variant?: "primary" | "secondary"; full?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} full={full} onClick={() => setOpen(true)} icon={<CalendarPlus className="size-4" aria-hidden="true" />}>
        {label}
      </Button>
      {/* Mounted only while open, so every opening starts from a clean form with fresh times. */}
      {open ? <BookDialog open onClose={() => setOpen(false)} leads={leads} context={context} /> : null}
    </>
  );
}
