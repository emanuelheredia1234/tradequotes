"use client";

import { useCallback, useState } from "react";
import { ApiError, api, errorText } from "@/lib/client/api";

interface State {
  pending: boolean;
  /** Message for the whole form; null while field errors explain the problem. */
  error: string | null;
  fields: Record<string, string>;
}

interface SubmitOptions {
  method?: "POST" | "PATCH" | "PUT" | "DELETE";
  /** Stay busy after success because the page is about to navigate away; stops the button flashing back to idle. */
  holdPending?: boolean;
}

export interface ApiForm<T> {
  pending: boolean;
  error: string | null;
  /** Server message for one of the form's fields, or null. */
  fieldError(name: string): string | null;
  /** Sends the body as JSON. Resolves to the response, or null after recording the error. */
  submit(path: string, body: unknown, opts?: SubmitOptions): Promise<T | null>;
}

const idle: State = { pending: false, error: null, fields: {} };

/**
 * Submission state for a form that posts JSON to the API: busy flag, per-field
 * errors and a form-level message. `fieldNames` lists the fields the form
 * actually renders; an error for any other field is shown as the form-level
 * message so it is never silently dropped.
 */
export function useApiForm<T = unknown>(fieldNames: readonly string[]): ApiForm<T> {
  const [state, setState] = useState<State>(idle);

  const submit = useCallback(
    async (path: string, body: unknown, opts: SubmitOptions = {}): Promise<T | null> => {
      setState({ pending: true, error: null, fields: {} });
      try {
        const data = await api<T>(path, { method: opts.method ?? "POST", body });
        if (!opts.holdPending) setState(idle);
        return data;
      } catch (err) {
        const all = err instanceof ApiError ? err.fields : {};
        const fields: Record<string, string> = {};
        const orphans: string[] = [];
        for (const [name, message] of Object.entries(all)) {
          if (fieldNames.includes(name)) fields[name] = message;
          else orphans.push(message);
        }
        const error = orphans[0] ?? (Object.keys(fields).length ? null : errorText(err));
        setState({ pending: false, error, fields });
        return null;
      }
    },
    [fieldNames],
  );

  return { pending: state.pending, error: state.error, fieldError: (name) => state.fields[name] ?? null, submit };
}
