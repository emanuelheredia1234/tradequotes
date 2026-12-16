"use client";

import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { hardNavigate } from "@/components/ui/hard-navigate";
import { PasswordInput } from "@/components/ui/password-input";
import { useApiForm } from "@/components/ui/use-api-form";

const FIELDS = ["password"] as const;

export function ResetForm({ token }: { token: string }) {
  const form = useApiForm<{ redirect: string }>(FIELDS);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = new FormData(event.currentTarget).get("password");
    const result = await form.submit("/api/auth/reset", { token, password }, { holdPending: true });
    if (result) hardNavigate(result.redirect);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {form.error ? <Notice tone="danger">{form.error}</Notice> : null}
      <Field label="New password" htmlFor="password" hint="At least 8 characters." error={form.fieldError("password")}>
        <PasswordInput id="password" name="password" autoComplete="new-password" required minLength={8} maxLength={200} invalid={Boolean(form.fieldError("password"))} />
      </Field>
      <Button type="submit" size="lg" full loading={form.pending}>
        Save password and sign in
      </Button>
    </form>
  );
}
