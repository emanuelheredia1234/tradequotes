import type { BrandKit, BusinessProfile, BusinessSettings, OnboardingState, SocialState, TimeWindow, Weekday } from "./types";

/** Starting values for a new business. Everything here is editable in settings. */

export const WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export const WEEKDAY_LABELS: Record<Weekday, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

const workday: TimeWindow[] = [{ start: "08:00", end: "18:00" }];

export function defaultBrand(): BrandKit {
  return {
    colors: { primary: "#16324f", accent: "#f97316", ink: "#0b1220", paper: "#f8f6f1" },
    fontPair: "bold",
    tone: "friendly, straightforward, local",
    tagline: "",
  };
}

export function defaultProfile(): BusinessProfile {
  return {
    about: "",
    usps: [],
    yearsInBusiness: null,
    licenseNumber: null,
    licensed: false,
    insured: false,
    serviceAreas: [],
    offers: [],
    reviews: [],
    rating: null,
    badges: [],
    emergencyService: false,
    socialLinks: {},
    ownerName: "",
    freeEstimates: false,
  };
}

export function defaultSettings(): BusinessSettings {
  return {
    estimate: {
      mode: "auto",
      validDays: 30,
      autoSendMaxCents: 2_500_000,
      priceBookOnly: false,
      showTiers: true,
      disclaimer: "",
    },
    booking: {
      enabled: true,
      visitMinutes: 30,
      windowMinutes: 120,
      slotStepMinutes: 120,
      capacityPerWindow: 1,
      minNoticeHours: 3,
      maxDaysAhead: 14,
      maxPerDay: 4,
      requirePhone: true,
      hours: { mon: workday, tue: workday, wed: workday, thu: workday, fri: workday, sat: [{ start: "09:00", end: "13:00" }], sun: [] },
      timeOff: [],
    },
    followUps: {
      enabled: true,
      stepsHours: [3, 24, 72, 168],
      expiryReminder: true,
      quietStart: 8,
      quietEnd: 20,
      reminderHours: [24, 3],
    },
    form: {
      headline: "",
      subhead: "",
      requirePhone: false,
      requireAddress: false,
      showGallery: true,
      showReviews: true,
      thankYou: "",
    },
    notifications: { emails: [], newLead: true, newBooking: true },
  };
}

export function defaultOnboarding(): OnboardingState {
  return { completed: [], dismissed: false, websiteAnalysis: null };
}

export function defaultSocial(): SocialState {
  return { profile: null, accounts: [], targets: {}, syncedAt: null };
}

/** Common US time zones offered in settings, most populous first. */
export const TIMEZONES: { id: string; label: string }[] = [
  { id: "America/New_York", label: "Eastern" },
  { id: "America/Chicago", label: "Central" },
  { id: "America/Denver", label: "Mountain" },
  { id: "America/Phoenix", label: "Arizona (no daylight saving)" },
  { id: "America/Los_Angeles", label: "Pacific" },
  { id: "America/Anchorage", label: "Alaska" },
  { id: "Pacific/Honolulu", label: "Hawaii" },
  { id: "America/Puerto_Rico", label: "Atlantic (Puerto Rico)" },
];

export const APP_NAME = "TradeQuotes";
