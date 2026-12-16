import type { EstimateTier, LeadAnswer, Review } from "@/lib/types";

/** How a business presents itself in email. Built once per send from the business row. */
export interface EmailBusiness {
  name: string;
  /** First name of the owner or main contact; may be empty. */
  ownerName: string;
  phone: string | null;
  /** Where replies go. */
  replyTo: string | null;
  /** One-line postal address, required on anything that is not purely transactional. */
  postalAddress: string;
  licenseNumber: string | null;
  /** Absolute URL of the logo image, or null. */
  logoUrl: string | null;
  colors: { primary: string; accent: string; ink: string };
}

/** A bookable arrival window offered as a button. */
export interface EmailSlot {
  /** "Tue, Jan 5 · 9–11 am" */
  label: string;
  /** Deep link that opens the estimate page with this window pre-selected. */
  url: string;
}

interface CustomerBase {
  business: EmailBusiness;
  customerFirstName: string;
  serviceName: string;
  /** Estimate page for this request (also where booking happens). */
  estimateUrl: string;
}

/** Present on every email that is not purely transactional. */
export interface Unsubscribable {
  unsubscribeUrl: string;
  /** "You're receiving this because you asked Acme Roofing for an estimate on Jan 5, 2027." */
  reason: string;
}

export interface EstimateContent {
  lowCents: number;
  highCents: number;
  /** Friendly paragraph addressed to the customer. */
  summary: string;
  /** What the customer told us (label: answer). */
  basedOn: LeadAnswer[];
  included: string[];
  canChange: string[];
  timeline: string;
  /** "Jan 5, 2027" */
  validUntil: string;
  tiers: EstimateTier[];
  disclaimer: string;
}

export interface EmailTemplates {
  /** Customer: the estimate itself, sent seconds after the request. */
  estimate_ready: CustomerBase &
    Unsubscribable & { estimate: EstimateContent; slots: EmailSlot[]; emergency: boolean; bookingEnabled: boolean };

  /** Customer: request received, a person will send the exact estimate (review mode or low confidence). */
  request_received: CustomerBase & Unsubscribable & { slots: EmailSlot[]; emergency: boolean; bookingEnabled: boolean };

  /** Customer: one step of the follow-up sequence for an estimate that has not been booked. */
  follow_up: CustomerBase &
    Unsubscribable & {
      /** 1-4 are the timed follow-ups, "expiry" is the reminder before the estimate lapses. */
      step: 1 | 2 | 3 | 4 | "expiry";
      estimate: EstimateContent;
      slots: EmailSlot[];
      /** A real review from this business, when one exists. */
      review: Review | null;
      /** A real job photo from this business, when one exists. */
      photoUrl: string | null;
      /** One-tap "not now" link that stops the sequence. */
      notNowUrl: string;
    };

  /** Customer: appointment confirmed (transactional). */
  booking_confirmed: CustomerBase & {
    /** "Free on-site visit" or "Service appointment". */
    appointmentLabel: string;
    /** "Tue, Jan 5 · arrives 9–11 am" */
    whenLabel: string;
    address: string;
    visitMinutes: number;
    /** Reschedule / cancel page. */
    manageUrl: string;
    googleCalendarUrl: string;
    rescheduled: boolean;
  };

  /** Customer: appointment canceled (transactional). */
  booking_canceled: CustomerBase & { whenLabel: string; canceledBy: "customer" | "business" };

  /** Customer: reminder before the appointment (transactional). */
  booking_reminder: CustomerBase & { hoursBefore: number; whenLabel: string; address: string; manageUrl: string };

  /** Contractor: a new quote request arrived. */
  contractor_new_lead: {
    business: EmailBusiness;
    leadName: string;
    leadEmail: string;
    leadPhone: string | null;
    serviceName: string;
    /** "ASAP", "Within 2 weeks", ... */
    timingLabel: string;
    location: string;
    answers: LeadAnswer[];
    description: string;
    photoCount: number;
    /** "$4,800 – $7,200" when an estimate was produced. */
    rangeText: string | null;
    /** sent: estimate already emailed. review: waiting for the contractor to approve. */
    estimateStatus: "sent" | "review" | "pending";
    reviewReasons: string[];
    emergency: boolean;
    /** Lead page in the dashboard. */
    leadUrl: string;
    /** "Instagram", "Facebook", ... or null. */
    sourceLabel: string | null;
  };

  /** Contractor: a visit or job was booked, moved or canceled. */
  contractor_booking: {
    business: EmailBusiness;
    change: "booked" | "rescheduled" | "canceled";
    leadName: string;
    leadPhone: string | null;
    serviceName: string;
    appointmentLabel: string;
    whenLabel: string;
    address: string;
    customerNote: string;
    rangeText: string | null;
    leadUrl: string;
  };

  /** Contractor: reminder of an upcoming appointment. */
  contractor_reminder: {
    business: EmailBusiness;
    hoursBefore: number;
    leadName: string;
    leadPhone: string | null;
    serviceName: string;
    whenLabel: string;
    address: string;
    leadUrl: string;
  };

  /** Account: password reset link. */
  password_reset: { resetUrl: string; expiresMinutes: number };

  /** Account: welcome after sign-up with the next steps. */
  welcome: { name: string; dashboardUrl: string };
}

export type EmailKind = keyof EmailTemplates;

export interface RenderedEmail {
  subject: string;
  /** Inbox preview line. */
  preheader: string;
  html: string;
  text: string;
}

export interface EmailAttachment {
  filename: string;
  contentType: string;
  contentBase64: string;
}

export interface OutgoingEmail {
  kind: EmailKind;
  to: string;
  /** Display name for the From header; the address itself comes from configuration. */
  fromName: string;
  replyTo: string | null;
  rendered: RenderedEmail;
  attachments?: EmailAttachment[];
  headers?: Record<string, string>;
  businessId?: string | null;
  leadId?: string | null;
  /** The same key is never sent twice. */
  dedupeKey?: string | null;
}
