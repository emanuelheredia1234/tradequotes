"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { ApiError, api, errorText } from "@/lib/client/api";
import type { OperationsSection, OperationsUpdate } from "@/lib/dto/operations";

type SectionData = { [U in OperationsUpdate as U["section"]]: U["data"] };

export interface OperationsForm<K extends OperationsSection> {
  value: Pick<SectionData, K>;
  update<S extends K>(section: S, patch: Partial<SectionData[S]>): void;
  dirty: boolean;
  pending: boolean;
  /** Message for the whole page, or null. */
  error: string | null;
  /** Server message for a field, by "section.path" ("followUps.stepsHours", "booking.hours.mon.0.end"). */
  fieldError(path: string): string | null;
  /** Every server message under a path prefix. */
  errorsUnder(prefix: string): string[];
  save(): Promise<boolean>;
  reset(): void;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Editing state for one or more sections of the operations settings, saved
 * with one Save button. Each changed section is sent on its own (the API
 * replaces one section at a time); after a save the screen shows what the
 * server stored, so normalised values (sorted reminders, trimmed notes) appear.
 */
export function useOperationsForm<K extends OperationsSection>(initial: Pick<SectionData, K>): OperationsForm<K> {
  const router = useRouter();
  const [saved, setSaved] = useState(initial);
  const [value, setValue] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  const sections = Object.keys(initial) as K[];
  const changed = sections.filter((s) => !same(value[s], saved[s]));
  const dirty = changed.length > 0;

  const update = useCallback(<S extends K>(section: S, patch: Partial<SectionData[S]>) => {
    setValue((current) => ({ ...current, [section]: { ...current[section], ...patch } }));
    const touched = Object.keys(patch).map((key) => `${section}.${key}`);
    setFields((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !touched.some((t) => key === t || key.startsWith(`${t}.`)))));
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    setPending(true);
    setError(null);
    setFields({});
    const errors: Record<string, string> = {};
    let failure: string | null = null;
    for (const section of changed) {
      try {
        const result = await api<{ section: K; data: SectionData[K] }>("/api/app/settings/operations", { method: "PATCH", body: { section, data: value[section] } });
        setSaved((current) => ({ ...current, [section]: result.data }));
        setValue((current) => ({ ...current, [section]: result.data }));
      } catch (err) {
        const messages = err instanceof ApiError ? err.fields : {};
        for (const [path, message] of Object.entries(messages)) errors[`${section}.${path.replace(/^data\.?/, "")}`.replace(/\.$/, "")] = message;
        failure ??= Object.keys(messages).length ? "Not saved yet. Check the fields marked below." : errorText(err);
      }
    }
    setFields(errors);
    setError(failure);
    setPending(false);
    router.refresh();
    return failure === null;
  }, [changed, router, value]);

  const reset = useCallback(() => {
    setValue(saved);
    setFields({});
    setError(null);
  }, [saved]);

  const errorsUnder = useMemo(
    () => (prefix: string) => Object.entries(fields).filter(([key]) => key === prefix || key.startsWith(`${prefix}.`)).map(([, message]) => message),
    [fields],
  );

  return { value, update, dirty, pending, error, fieldError: (path) => fields[path] ?? null, errorsUnder, save, reset };
}
