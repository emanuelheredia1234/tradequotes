import type { LeadTiming } from "@/lib/types";
import { randomId } from "../analytics";
import type { UploadedPhoto } from "../photo-uploads";

export type Step = 1 | 2 | 3;

/** Everything typed into the quote form so far. Answers are kept as typed and converted on submit. */
export interface QuoteDraft {
  serviceKey: string | null;
  /** "Something else" was chosen instead of a listed service. */
  other: boolean;
  customService: string;
  answers: Record<string, string>;
  postalCode: string;
  timing: LeadTiming | null;
  description: string;
  name: string;
  email: string;
  phone: string;
  photos: UploadedPhoto[];
  /** Ties photos uploaded before submitting to this request. */
  draftKey: string;
  /** When the form was first opened (ms since epoch), for the submission's elapsed time. */
  openedAt: number;
  started: boolean;
}

const VERSION = 1;
const TIMINGS: readonly LeadTiming[] = ["asap", "two_weeks", "flexible", "researching"];

export function emptyDraft(): QuoteDraft {
  return {
    serviceKey: null,
    other: false,
    customService: "",
    answers: {},
    postalCode: "",
    timing: null,
    description: "",
    name: "",
    email: "",
    phone: "",
    photos: [],
    draftKey: randomId(24),
    openedAt: Date.now(),
    started: false,
  };
}

const storageKey = (slug: string) => `tq:quote:${slug}`;

const str = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

/**
 * The saved draft for this quote page, or null. Session storage only: the
 * draft survives a reload or a trip to the camera app, and is gone when the
 * tab is closed. Anything malformed is ignored rather than trusted.
 */
export function loadDraft(slug: string): QuoteDraft | null {
  let raw: unknown;
  try {
    const text = window.sessionStorage.getItem(storageKey(slug));
    if (!text) return null;
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || (raw as { v?: unknown }).v !== VERSION) return null;
  const d = raw as Record<string, unknown>;
  const draftKey = str(d.draftKey, 64);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(draftKey)) return null;
  const answers: Record<string, string> = {};
  if (d.answers && typeof d.answers === "object") {
    for (const [key, value] of Object.entries(d.answers as Record<string, unknown>)) if (typeof value === "string") answers[key.slice(0, 64)] = value.slice(0, 500);
  }
  const photos = Array.isArray(d.photos)
    ? (d.photos as unknown[])
        .filter((p): p is UploadedPhoto => Boolean(p && typeof p === "object" && typeof (p as UploadedPhoto).id === "string" && typeof (p as UploadedPhoto).thumbUrl === "string"))
        .slice(0, 8)
    : [];
  const timing = TIMINGS.find((t) => t === d.timing) ?? null;
  return {
    serviceKey: typeof d.serviceKey === "string" ? d.serviceKey.slice(0, 64) : null,
    other: d.other === true,
    customService: str(d.customService, 80),
    answers,
    postalCode: str(d.postalCode, 10),
    timing,
    description: str(d.description, 3000),
    name: str(d.name, 80),
    email: str(d.email, 160),
    phone: str(d.phone, 32),
    photos,
    draftKey,
    openedAt: typeof d.openedAt === "number" && d.openedAt <= Date.now() ? d.openedAt : Date.now(),
    started: d.started === true,
  };
}

export function saveDraft(slug: string, draft: QuoteDraft): void {
  try {
    window.sessionStorage.setItem(storageKey(slug), JSON.stringify({ v: VERSION, ...draft }));
  } catch {
    // Private mode or a full quota: the form still works, it just will not survive a reload.
  }
}

export function clearDraft(slug: string): void {
  try {
    window.sessionStorage.removeItem(storageKey(slug));
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}
