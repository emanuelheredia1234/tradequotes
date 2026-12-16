"use client";

import { useRouter } from "next/navigation";
import { useRef, type FormEvent } from "react";
import { LogOut } from "lucide-react";
import { useSignOut } from "@/components/app-shell/use-sign-out";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/field";
import { PasswordInput } from "@/components/ui/password-input";
import { useToast } from "@/components/ui/toast";
import { useApiForm } from "@/components/ui/use-api-form";

const NAME_FIELDS = ["name"] as const;
const PASSWORD_FIELDS = ["current", "next"] as const;

function NameForm({ name, email }: { name: string; email: string }) {
  const form = useApiForm(NAME_FIELDS);
  const toast = useToast();
  const router = useRouter();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const saved = await form.submit("/api/auth/account", { name: new FormData(event.currentTarget).get("name") }, { method: "PATCH" });
    if (!saved) return;
    toast.success("Name saved");
    // The name is also shown in the shell around this page.
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {form.error ? <Notice tone="danger">{form.error}</Notice> : null}
      <Field label="Your name" htmlFor="name" error={form.fieldError("name")}>
        <Input id="name" name="name" type="text" autoComplete="name" autoCapitalize="words" defaultValue={name} required maxLength={80} invalid={Boolean(form.fieldError("name"))} />
      </Field>
      <Field label="Email" htmlFor="account-email" hint="You sign in with this address. It cannot be changed here.">
        <Input id="account-email" type="email" value={email} readOnly disabled />
      </Field>
      <Button type="submit" loading={form.pending}>
        Save name
      </Button>
    </form>
  );
}

function PasswordForm({ email }: { email: string }) {
  const form = useApiForm(PASSWORD_FIELDS);
  const toast = useToast();
  const formRef = useRef<HTMLFormElement>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const saved = await form.submit("/api/auth/password", { current: data.get("current"), next: data.get("next") });
    if (!saved) return;
    formRef.current?.reset();
    toast.success("Password changed");
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-4">
      {form.error ? <Notice tone="danger">{form.error}</Notice> : null}
      {/* Lets password managers tie the new password to the right account. */}
      <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
      <Field label="Current password" htmlFor="current" error={form.fieldError("current")}>
        <PasswordInput id="current" name="current" autoComplete="current-password" required maxLength={200} invalid={Boolean(form.fieldError("current"))} />
      </Field>
      <Field label="New password" htmlFor="next" hint="At least 8 characters." error={form.fieldError("next")}>
        <PasswordInput id="next" name="next" autoComplete="new-password" required minLength={8} maxLength={200} invalid={Boolean(form.fieldError("next"))} />
      </Field>
      <Button type="submit" loading={form.pending}>
        Change password
      </Button>
    </form>
  );
}

export function AccountForms({ name, email }: { name: string; email: string }) {
  const { signingOut, signOut } = useSignOut();

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Your details" />
        <CardBody>
          <NameForm name={name} email={email} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Password" description="Changing it signs you out on every other device." />
        <CardBody>
          <PasswordForm email={email} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Sign out" description="Ends your session on this device only." />
        <CardBody>
          <Button variant="secondary" onClick={signOut} loading={signingOut} icon={<LogOut className="size-[18px]" aria-hidden="true" />}>
            Sign out
          </Button>
        </CardBody>
      </Card>
    </div>
  );
}
