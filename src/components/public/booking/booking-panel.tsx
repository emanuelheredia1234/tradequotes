"use client";

import { ArrowLeft, Clock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { BookingDto, BookingRequest, EstimateView, SlotDto } from "@/lib/api";
import { ApiError, api, errorText } from "@/lib/client/api";
import { normalizePhone } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/field";
import { sendEvent } from "../analytics";
import { BookingConfirmed } from "./booking-summary";
import { AllSlotsLoader, NoTimes, SlotButton, useAllSlots } from "./slot-chooser";

interface Props {
  token: string;
  booking: EstimateView["booking"];
  business: Pick<EstimateView["business"], "slug" | "name" | "ownerName" | "phone">;
  contactPhone: string;
  /** Window picked from an email link, when it is still open. */
  initialSlot: SlotDto | null;
  /** The emailed window is no longer open. */
  slotGone: boolean;
  /** The contractor viewing their customer's page: times can be seen but not booked. */
  preview?: boolean;
  /** "Times are Eastern time": the quick choices show no zone of their own. */
  timezoneNote: string;
}

/**
 * Booking on the estimate page: the soonest windows as one-tap choices, the
 * full two weeks on request, then the address and a confirm button.
 */
export function BookingPanel({ token, booking, business, contactPhone, initialSlot, slotGone, preview = false, timezoneNote }: Props) {
  const router = useRouter();
  const [booked, setBooked] = useState<BookingDto | null>(booking.existing);
  const [selected, setSelected] = useState<SlotDto | null>(initialSlot);
  const [showAll, setShowAll] = useState(false);
  const [notice, setNotice] = useState<string | null>(slotGone ? "The time in your email has just been taken. Here are the times still open." : null);
  const all = useAllSlots(`/api/public/leads/${token}/slots`);
  const startedSent = useRef(false);
  const owner = business.ownerName || business.name;

  // The server-rendered booking wins once it changes (for example after a refresh following a booking elsewhere).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (booking.existing) setBooked(booking.existing);
  }, [booking.existing]);

  const pick = (slot: SlotDto) => {
    if (preview) {
      setNotice("Preview only: booking is off while you are signed in as the business. Your customer books from this page.");
      return;
    }
    setSelected(slot);
    setNotice(null);
    if (!startedSent.current) {
      startedSent.current = true;
      sendEvent(business.slug, "booking_started");
    }
  };

  const onConflict = (message: string) => {
    setSelected(null);
    setNotice(message);
    setShowAll(true);
    void all.load();
    router.refresh();
  };

  if (!booking.enabled) return null;

  if (booked) return <BookingConfirmed booking={booked} label={booking.label} ownerName={owner} timezoneNote={timezoneNote} />;

  if (selected) {
    return (
      <BookingForm
        token={token}
        slot={selected}
        requirePhone={booking.requirePhone}
        contactPhone={contactPhone}
        ownerName={owner}
        onBack={() => setSelected(null)}
        onConflict={onConflict}
        onBooked={(dto) => {
          setBooked(dto);
          router.refresh();
        }}
      />
    );
  }

  return (
    <div>
      {notice ? (
        <Notice tone={preview ? "info" : "warn"} className="mb-4">
          {notice}
        </Notice>
      ) : null}
      {showAll ? (
        <>
          <AllSlotsLoader state={all} selected={null} onPick={pick} />
          {booking.quick.length ? (
            <Button variant="ghost" className="mt-3 -ml-2" onClick={() => setShowAll(false)} icon={<ArrowLeft className="size-4" aria-hidden="true" />}>
              Back to the soonest times
            </Button>
          ) : null}
        </>
      ) : booking.quick.length ? (
        <>
          <p className="mb-2.5 text-sm font-semibold text-ink">Soonest open times</p>
          <div className="grid gap-2.5">
            {booking.quick.map((slot) => (
              <SlotButton key={slot.start} slot={slot} onClick={() => pick(slot)} />
            ))}
          </div>
          <p className="mt-2.5 text-xs text-muted">{timezoneNote}. The window is when we arrive.</p>
          <Button variant="secondary" size="lg" full className="mt-3" onClick={() => setShowAll(true)}>
            See more times
          </Button>
        </>
      ) : (
        <NoTimes phone={business.phone} businessName={business.name} />
      )}
    </div>
  );
}

type BookingField = "address" | "phone" | "note" | "start";

function BookingForm({
  token,
  slot,
  requirePhone,
  contactPhone,
  ownerName,
  onBack,
  onConflict,
  onBooked,
}: {
  token: string;
  slot: SlotDto;
  requirePhone: boolean;
  contactPhone: string;
  ownerName: string;
  onBack: () => void;
  onConflict: (message: string) => void;
  onBooked: (booking: BookingDto) => void;
}) {
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState(contactPhone);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Partial<Record<BookingField, string>>>({});
  useEffect(() => {
    const input = document.getElementById("booking-address");
    input?.focus({ preventScroll: true });
    input?.closest("section")?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const found: typeof fields = {};
    if (address.trim().length < 5) found.address = "Enter the street address for the visit.";
    if (phone.trim() && !normalizePhone(phone)) found.phone = "Enter a valid phone number.";
    else if (requirePhone && !normalizePhone(phone)) found.phone = `Enter a phone number so ${ownerName} can reach you on the day.`;
    setFields(found);
    setError(null);
    if (Object.keys(found).length) return;

    setPending(true);
    const body: BookingRequest = { start: slot.start, address: address.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) };
    try {
      const result = await api<{ booking: BookingDto }>(`/api/public/leads/${token}/booking`, { body });
      onBooked(result.booking);
    } catch (err) {
      setPending(false);
      if (err instanceof ApiError && err.status === 409) {
        // Taken by someone else, or already booked from another tab: either way the choices must be re-read.
        onConflict(err.message || "That time was just taken. Please pick another.");
        return;
      }
      if (err instanceof ApiError && Object.keys(err.fields).length) {
        setFields(err.fields);
        if (err.fields.start) setError(err.fields.start);
        return;
      }
      setError(`${errorText(err)} Your choice is kept; tap the button again when you are ready.`);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5">
      <div className="flex items-center justify-between gap-3 rounded-(--radius-control) bg-(--brand-soft) px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <Clock className="size-5 shrink-0 text-(--brand-ink)" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-[15px] font-bold text-ink">{slot.dayLabel}</p>
            <p className="text-sm text-ink-2">Arrives {slot.timeLabel}</p>
          </div>
        </div>
        <button type="button" onClick={onBack} disabled={pending} className="inline-flex h-11 shrink-0 items-center rounded-lg px-3 text-sm font-semibold text-(--brand-ink) hover:bg-surface">
          Change
        </button>
      </div>

      <Field label="Street address" htmlFor="booking-address" error={fields.address} hint="Where the work is, including any unit number.">
        <Input
          id="booking-address"
          name="street-address"
          autoComplete="street-address"
          enterKeyHint="next"
          maxLength={240}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          invalid={Boolean(fields.address)}
        />
      </Field>
      <Field label="Phone" htmlFor="booking-phone" optional={!requirePhone} error={fields.phone} hint={`So ${ownerName} can reach you on the day of the visit.`}>
        <Input
          id="booking-phone"
          name="tel"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          enterKeyHint="next"
          maxLength={32}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          invalid={Boolean(fields.phone)}
        />
      </Field>
      <Field label="Anything we should know?" htmlFor="booking-note" optional error={fields.note} hint="Gate code, parking, pets, the best door to use.">
        <Textarea id="booking-note" name="note" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} invalid={Boolean(fields.note)} />
      </Field>

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <div>
        <Button type="submit" size="lg" full loading={pending}>
          Confirm this time
        </Button>
        <p aria-live="polite" className="mt-2 text-center text-sm text-muted">
          {pending ? "Booking your time…" : "You can change or cancel it any time."}
        </p>
      </div>
    </form>
  );
}
