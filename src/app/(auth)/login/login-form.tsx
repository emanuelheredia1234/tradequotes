"use client";

import Link from "next/link";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/field";
import { hardNavigate } from "@/components/ui/hard-navigate";
import { PasswordInput } from "@/components/ui/password-input";
import { useApiForm } from "@/components/ui/use-api-form";

const FIELDS = ["email", "password"] as const;

export function LoginForm({ next }: { next: string | null }) {
  const form = useApiForm<{ redirect: string }>(FIELDS);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const result = await form.submit("/api/auth/login", { email: data.get("email"), password: data.get("password"), next }, { holdPending: true });
    if (result) hardNavigate(result.redirect);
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
      <Field label="Password" htmlFor="password" error={form.fieldError("password")}>
        <PasswordInput id="password" name="password" autoComplete="current-password" required maxLength={200} invalid={Boolean(form.fieldError("password"))} />
      </Field>
      <Button type="submit" size="lg" full loading={form.pending}>
        Sign in
      </Button>
      <p className="-mb-2 text-center text-sm">
        <Link href="/forgot-password" className="inline-flex min-h-11 items-center px-2 font-medium text-muted underline-offset-4 hover:text-ink hover:underline">
          Forgot your password?
        </Link>
      </p>
    </form>
  );
}
