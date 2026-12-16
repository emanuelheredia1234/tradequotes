import "server-only";
import { renderDoc, type EmailDoc } from "./layout";
import { bookingCanceled } from "./templates/booking-canceled";
import { bookingConfirmed } from "./templates/booking-confirmed";
import { bookingReminder } from "./templates/booking-reminder";
import { contractorBooking } from "./templates/contractor-booking";
import { contractorNewLead } from "./templates/contractor-new-lead";
import { contractorReminder } from "./templates/contractor-reminder";
import { estimateReady } from "./templates/estimate-ready";
import { followUp } from "./templates/follow-up";
import { passwordReset } from "./templates/password-reset";
import { requestReceived } from "./templates/request-received";
import { welcome } from "./templates/welcome";
import type { EmailKind, EmailTemplates, RenderedEmail } from "./types";

const TEMPLATES: { [K in EmailKind]: (data: EmailTemplates[K]) => EmailDoc } = {
  estimate_ready: estimateReady,
  request_received: requestReceived,
  follow_up: followUp,
  booking_confirmed: bookingConfirmed,
  booking_canceled: bookingCanceled,
  booking_reminder: bookingReminder,
  contractor_new_lead: contractorNewLead,
  contractor_booking: contractorBooking,
  contractor_reminder: contractorReminder,
  password_reset: passwordReset,
  welcome,
};

/** Subject, preheader, HTML and plain-text parts of one email. Pure: no database, no network. */
export function renderEmail<K extends EmailKind>(kind: K, data: EmailTemplates[K]): RenderedEmail {
  return renderDoc(TEMPLATES[kind](data));
}
