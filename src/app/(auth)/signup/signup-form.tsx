"use client";

import Link from "next/link";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/field";
import { hardNavigate } from "@/components/ui/hard-navigate";
import { PasswordInput } from "@/components/ui/password-input";
import { useApiForm } from "@/components/ui/use-api-form";

const FIELDS = ["name", "email", "password"] as const;

export function SignupForm() {
  const form = useApiForm<{ redirect: string }>(FIELDS);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const result = await form.submit(
      "/api/auth/signup",
      { name: data.get("name"), email: data.get("email"), password: data.get("password") },
      { holdPending: true },
    );
    if (result) hardNavigate(result.redirect);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {form.error ? <Notice tone="danger">{form.error}</Notice> : null}
      <Field label="Your name" htmlFor="name" error={form.fieldError("name")}>
        <Input id="name" name="name" type="text" autoComplete="name" autoCapitalize="words" required maxLength={80} invalid={Boolean(form.fieldError("name"))} />
      </Field>
      <Field label="Email" htmlFor="email" hint="New quote requests and bookings are sent here." error={form.fieldError("email")}>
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
      <Field label="Password" htmlFor="password" hint="At least 8 characters." error={form.fieldError("password")}>
        <PasswordInput id="password" name="password" autoComplete="new-password" required minLength={8} maxLength={200} invalid={Boolean(form.fieldError("password"))} />
      </Field>
      <Button type="submit" size="lg" full loading={form.pending}>
        Create account
      </Button>
      <p className="text-center text-[13px] leading-relaxed text-muted">
        By creating an account you agree to the{" "}
        <Link href="/terms" className="underline underline-offset-2 hover:text-ink">
          Terms
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="underline underline-offset-2 hover:text-ink">
          Privacy Policy
        </Link>
        .
      </p>
    </form>
  );
}
