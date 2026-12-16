import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Notice } from "@/components/ui/card";
import { signupOpen } from "@/server/auth/accounts";
import { currentUser } from "@/server/auth/current";
import { AuthCard, authLinkClass } from "../auth-card";
import { SignupForm } from "./signup-form";

export const metadata: Metadata = { title: "Create your account" };
export const dynamic = "force-dynamic";

export default async function SignupPage() {
  if (await currentUser()) redirect("/app");
  const open = await signupOpen();

  return (
    <AuthCard
      title="Create your account"
      description="Start with your name and email. Next you will add your business, then your job photos."
      footer={
        <>
          Already have an account?{" "}
          <Link href="/login" className={authLinkClass}>
            Sign in
          </Link>
        </>
      }
    >
      {open ? (
        <SignupForm />
      ) : (
        <Notice tone="warn" title="Sign-ups are closed">
          This site is not taking new accounts right now. If you already have one, sign in below.
        </Notice>
      )}
    </AuthCard>
  );
}
