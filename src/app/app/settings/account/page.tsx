import type { Metadata } from "next";
import { requireUser } from "@/server/auth/current";
import { AccountForms } from "./account-forms";

export const metadata: Metadata = { title: "Account" };
export const dynamic = "force-dynamic";

// The settings layout supplies the page heading and the tabs; this page adds only its cards.
export default async function AccountPage() {
  const user = await requireUser("/app/settings/account");
  return (
    <div className="max-w-2xl">
      <AccountForms name={user.name} email={user.email} />
    </div>
  );
}
