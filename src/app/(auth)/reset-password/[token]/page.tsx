import type { Metadata } from "next";
import Link from "next/link";
import { LinkButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { RESET_TOKEN_MINUTES, resetTokenUsable } from "@/server/auth/accounts";
import { AuthCard, authLinkClass, standaloneLinkClass } from "../../auth-card";
import { ResetForm } from "./reset-form";

export const metadata: Metadata = {
  title: "Choose a new password",
  // The address holds the reset token; it must not travel to other sites in a Referer header.
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";

export default async function ResetPasswordPage({ params }: PageProps<"/reset-password/[token]">) {
  const { token } = await params;
  // Looking does not spend the link, so email scanners that open it do no harm.
  const usable = await resetTokenUsable(token);

  return (
    <AuthCard
      title="Choose a new password"
      description={usable ? "You will be signed in with it straight away, and signed out on any other device." : undefined}
      footer={
        <Link href="/login" className={`${authLinkClass} ${standaloneLinkClass}`}>
          Back to sign in
        </Link>
      }
    >
      {usable ? (
        <ResetForm token={token} />
      ) : (
        <div className="space-y-4">
          <Notice tone="warn" title="This link no longer works">
            Reset links work once and expire after {RESET_TOKEN_MINUTES} minutes. Ask for a new one and use it straight away.
          </Notice>
          <LinkButton href="/forgot-password" size="lg" full>
            Send a new link
          </LinkButton>
        </div>
      )}
    </AuthCard>
  );
}
