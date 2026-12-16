import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/card";
import { requireUser } from "@/server/auth/current";
import { AccountForms } from "./account-forms";

export const metadata: Metadata = { title: "Account" };
export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const user = await requireUser("/app/settings/account");
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Account" description="Your own sign-in details. Business details live under Settings." />
      <AccountForms name={user.name} email={user.email} />
    </div>
  );
}
