/**
 * Shapes the first-run setup exchanges with the server. Plain JSON, safe for
 * client components: nothing here imports server code.
 */
import type { BrandKit, PhotoAnalysis, Review } from "@/lib/types";

/** The screens of the guided setup, in order. */
export type SetupStepId = "website" | "photos" | "brand" | "prices" | "details" | "social" | "ads";

export interface SetupStepInfo {
  id: SetupStepId;
  /** Short name for the step list. */
  title: string;
  /** Required by law: the step offers no "Skip for now". */
  required: boolean;
  /** Nice to have: not counted when telling the contractor how far along they are. */
  optional: boolean;
}

export const SETUP_STEPS: readonly SetupStepInfo[] = [
  { id: "website", title: "Your website", required: false, optional: false },
  { id: "photos", title: "Photos of your work", required: false, optional: false },
  { id: "brand", title: "Your brand", required: false, optional: false },
  { id: "prices", title: "Your prices", required: false, optional: false },
  { id: "details", title: "Contact details", required: true, optional: false },
  { id: "social", title: "Social accounts", required: false, optional: true },
  { id: "ads", title: "Your first ads", required: false, optional: false },
];

export const SETUP_STEP_IDS = SETUP_STEPS.map((step) => step.id);

export function setupStepPath(id: SetupStepId | "done"): string {
  return `/app/onboarding/${id}`;
}

/** The step after `id`, or the finish screen after the last one. */
export function nextSetupPath(id: SetupStepId): string {
  const index = SETUP_STEP_IDS.indexOf(id);
  const next = SETUP_STEP_IDS[index + 1];
  return setupStepPath(next ?? "done");
}

/** The step before `id`, or null for the first one. */
export function previousSetupPath(id: SetupStepId | "done"): string | null {
  const index = id === "done" ? SETUP_STEP_IDS.length : SETUP_STEP_IDS.indexOf(id);
  const previous = SETUP_STEP_IDS[index - 1];
  return previous ? setupStepPath(previous) : null;
}

export function isSetupStepId(value: string): value is SetupStepId {
  return (SETUP_STEP_IDS as readonly string[]).includes(value);
}

export interface SetupStepState {
  id: SetupStepId;
  title: string;
  done: boolean;
  optional: boolean;
  /** One line on where the step stands, e.g. "3 photos" or "Reading your website". */
  summary: string;
}

export interface SetupProgress {
  steps: SetupStepState[];
  /** Done steps among those that count (optional ones are left out). */
  doneCount: number;
  totalCount: number;
  /** Every step that counts is done. */
  finished: boolean;
  /** The contractor hid the checklist on the overview. */
  dismissed: boolean;
  /** First step that still needs doing (optional ones only when nothing else is left), or null when all are done. */
  nextStep: SetupStepId | null;
}

// ───────────────────────────── website ─────────────────────────────

export type ScanState = "idle" | "queued" | "running" | "retrying" | "done" | "failed";

export interface WebsiteScanStatus {
  websiteUrl: string | null;
  state: ScanState;
  /** 0-100 as reported by the job. */
  pct: number;
  /** What the scan is doing right now, e.g. "Reading your website". */
  note: string | null;
  /** Plain-language reason when the scan failed. */
  error: string | null;
}

/** A type alias, not an interface, so route handlers can return it as a JSON record. */
export type OnboardingStatus = {
  progress: SetupProgress;
  website: WebsiteScanStatus;
};

/** The editable facts of the website step. Empty strings when nothing is known. */
export interface WebsiteFacts {
  name: string;
  websiteUrl: string;
  phone: string;
  email: string;
  addressLine: string;
  city: string;
  /** Two-letter US state code, or empty. */
  region: string;
  postalCode: string;
  serviceAreas: string[];
  about: string;
}

/** A claim from the website that may only reach ads once the contractor confirms it. */
export type ClaimKey = "licensed" | "insured" | "freeEstimates" | "emergencyService" | "licenseNumber" | "yearsInBusiness" | "rating" | `offer-${number}`;

export interface ClaimChoice {
  key: ClaimKey;
  label: string;
  /** The words or number found on the site. */
  detail: string;
  /** Ticked from the start: the site said it plainly. */
  preselected: boolean;
  /** Only offered while this other claim is confirmed (a licence number needs "licensed"). */
  requires: ClaimKey | null;
}

export interface WebsiteFindings {
  facts: WebsiteFacts;
  logoUrl: string | null;
  colors: BrandKit["colors"];
  /** Colours differ from the starting palette, so they came from the site. */
  colorsFromSite: boolean;
  /** Reviews published on the contractor's own site, word for word. */
  reviews: Review[];
  /** Strengths the reading took from the site; only those the contractor keeps are used in ads. */
  strengths: string[];
  /** Claims waiting for confirmation; empty when there are none. */
  claims: ClaimChoice[];
}

export interface WebsiteSaveBody {
  facts: WebsiteFacts;
  /** Keys of the claims the contractor confirmed; null when there were none to review. */
  acceptClaims: ClaimKey[] | null;
  /** Texts of the website reviews to keep; the others are removed. Null when none were shown. */
  keepReviews: string[] | null;
  /** The strengths to keep, as shown; the others are removed. Null when none were shown. */
  keepStrengths: string[] | null;
}

// ───────────────────────────── photos ─────────────────────────────

export interface SetupPhoto {
  id: string;
  thumbUrl: string;
  url: string;
  /** Null until the background check has looked at the photo. */
  stage: PhotoAnalysis["stage"] | null;
  caption: string;
  hasPeople: boolean;
}

export type SetupPhotos = {
  photos: SetupPhoto[];
  /** The background check is still looking at some photos. */
  analyzing: boolean;
};

export const RECOMMENDED_PHOTOS = 5;

// ───────────────────────────── details ─────────────────────────────

export interface DetailsFacts {
  phone: string;
  addressLine: string;
  city: string;
  region: string;
  postalCode: string;
  ownerName: string;
}
