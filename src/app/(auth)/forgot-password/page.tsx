import type { Metadata } from "next";
import Link from "next/link";
import { RESET_TOKEN_MINUTES } from "@/server/auth/accounts";
import { AuthCard, authLinkClass } from "../auth-card";
import { ForgotForm } from "./forgot-form";

export const metadata: Metadata = { title: "Reset your password" };

export default function ForgotPasswordPage() {
  return (
    <AuthCard
      title="Reset your password"
      description="Enter the email you signed up with and we will send you a link to choose a new password."
      footer={
        <>
          Remembered it?{" "}
          <Link href="/login" className={authLinkClass}>
            Back to sign in
          </Link>
        </>
      }
    >
      <ForgotForm validMinutes={RESET_TOKEN_MINUTES} />
    </AuthCard>
  );
}
