"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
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

  const update = useCallback((patch: Partial<SectionData[S]> | ((current: SectionData[S]) => SectionData[S])) => {
    setValue((current) => (typeof patch === "function" ? patch(current) : { ...current, ...patch }));
    if (typeof patch !== "function") {
      const touched = Object.keys(patch);
      setFields((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !touched.some((t) => key === t || key.startsWith(`${t}.`)))));
    }
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    setPending(true);
    setError(null);
    setFields({});
    try {
      const result = await api<ProfileSaveResult<S>>("/api/app/settings/profile", { method: "PATCH", body: { section, data: value } });
      setSaved(result.data);
      setValue(result.data);
      // Server-rendered parts of the screen (setup notices, the business name in the shell) read the saved row.
      router.refresh();
      return true;
    } catch (err) {
      const fieldMessages = err instanceof ApiError ? err.fields : {};
      setFields(fieldMessages);
      // "_" is a problem with the section as a whole, which no single field can show.
      // Take the contractor to the first field that needs attention once React has marked it.
      if (Object.keys(fieldMessages).length) {
        requestAnimationFrame(() => {
          const first = document.querySelector<HTMLElement>('form [aria-invalid="true"]');
          first?.focus({ preventScroll: true });
          first?.scrollIntoView({ block: "center", behavior: "smooth" });
        });
      }
      setError(fieldMessages._ ?? (Object.keys(fieldMessages).length ? "Not saved yet. Check the fields marked below." : errorText(err)));
      return false;
    } finally {
      setPending(false);
    }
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
