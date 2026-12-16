"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState } from "react";
import { ApiError, api, errorText } from "@/lib/client/api";
import type { ProfileSaveResult, ProfileSection, SectionData } from "@/lib/dto/settings";

export interface SectionForm<S extends ProfileSection> {
  value: SectionData[S];
  /** Replaces part of the value; clears the server's message for the fields it touches. */
  update(patch: Partial<SectionData[S]> | ((current: SectionData[S]) => SectionData[S])): void;
  dirty: boolean;
  pending: boolean;
  /** Message for the whole form, or null. */
  error: string | null;
  /** Server message for a field, by its path inside the section ("reviews.2.text"). */
  fieldError(path: string): string | null;
  /** Server messages for every field under a path prefix. */
  errorsUnder(prefix: string): string[];
  /** Saves the section. Resolves true when it was stored. */
  save(): Promise<boolean>;
  /** Puts back the last saved value. */
  reset(): void;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What the form shows once a save succeeded: the stored value (phone formatted, lists de-duplicated), unless the
 * contractor kept typing while the request was on its way. Those edits are kept, and stay unsaved.
 */
export function valueAfterSave<T>(current: T, sent: T, stored: T): T {
  return current === sent ? stored : current;
}

/**
 * Runs `work` unless a previous run guarded by the same flag is still going, in which case it answers null
 * without running it: a second Enter or tap while saving must not send the section twice.
 */
export async function runExclusive<T>(flag: { current: boolean }, work: () => Promise<T>): Promise<T | null> {
  if (flag.current) return null;
  flag.current = true;
  try {
    return await work();
  } finally {
    flag.current = false;
  }
}

/**
 * Editing state of one settings section: the value on screen, the value last
 * saved, and the server's verdict on the last save. After a save the screen
 * shows what the server stored (phone formatted, lists de-duplicated), so what
 * the contractor sees is always the truth.
 */
export function useSectionForm<S extends ProfileSection>(section: S, initial: SectionData[S]): SectionForm<S> {
  const router = useRouter();
  const [saved, setSaved] = useState(initial);
  const [value, setValue] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  const dirty = useMemo(() => !same(value, saved), [value, saved]);
  // A second Enter or tap while a save is running must not send the section twice.
  const inFlight = useRef(false);

  const update = useCallback((patch: Partial<SectionData[S]> | ((current: SectionData[S]) => SectionData[S])) => {
    setValue((current) => (typeof patch === "function" ? patch(current) : { ...current, ...patch }));
    if (typeof patch !== "function") {
      const touched = Object.keys(patch);
      setFields((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !touched.some((t) => key === t || key.startsWith(`${t}.`)))));
    }
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    const sent = value;
    const outcome = await runExclusive(inFlight, async () => {
      setPending(true);
      setError(null);
      setFields({});
      try {
        const result = await api<ProfileSaveResult<S>>("/api/app/settings/profile", { method: "PATCH", body: { section, data: sent } });
        setSaved(result.data);
        setValue((current) => valueAfterSave(current, sent, result.data));
        // Server-rendered parts of the screen (setup notices, the business name in the shell) read the saved row.
        router.refresh();
        return true;
      } catch (err) {
        const fieldMessages = err instanceof ApiError ? err.fields : {};
        setFields(fieldMessages);
        // Take the contractor to the first field that needs attention once React has marked it.
        if (Object.keys(fieldMessages).length) {
          requestAnimationFrame(() => {
            const first = document.querySelector<HTMLElement>('form [aria-invalid="true"]');
            first?.focus({ preventScroll: true });
            first?.scrollIntoView({ block: "center", behavior: "smooth" });
          });
        }
        // "_" is a problem with the section as a whole, which no single field can show.
        setError(fieldMessages._ ?? (Object.keys(fieldMessages).length ? "Not saved yet. Check the fields marked below." : errorText(err)));
        return false;
      } finally {
        setPending(false);
      }
    });
    return outcome ?? false;
  }, [router, section, value]);

  const reset = useCallback(() => {
    setValue(saved);
    setFields({});
    setError(null);
  }, [saved]);

  return {
    value,
    update,
    dirty,
    pending,
    error,
    fieldError: (path) => fields[path] ?? null,
    errorsUnder: (prefix) => Object.entries(fields).filter(([key]) => key === prefix || key.startsWith(`${prefix}.`)).map(([, message]) => message),
    save,
    reset,
  };
}
