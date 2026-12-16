"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/field";
import { useApiForm } from "@/components/ui/use-api-form";

const FIELDS = ["email"] as const;

export function ForgotForm({ validMinutes }: { validMinutes: number }) {
  const form = useApiForm(FIELDS);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim();
    if (await form.submit("/api/auth/forgot", { email })) setSentTo(email);
  }

  if (sentTo) {
    // Deliberately the same message whether or not the address has an account.
    return (
      <Notice tone="ok" title="Check your email">
        If there is an account for <span className="break-all font-semibold">{sentTo}</span>, a reset link is on its way. It works for {validMinutes} minutes. If it does not arrive
        soon, look in your spam folder.
      </Notice>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {form.error ? <Notice tone="danger">{form.error}</Notice> : null}
      <Field label="Email" htmlFor="email" error={form.fieldError("email")}>
        <Input
          id="email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          maxLength={254}
          invalid={Boolean(form.fieldError("email"))}
        />
      </Field>
      <Button type="submit" size="lg" full loading={form.pending}>
        Send reset link
      </Button>
    </form>
  );
}
