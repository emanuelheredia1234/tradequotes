import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { safeNextPath } from "@/server/auth/accounts";
import { currentUser } from "@/server/auth/current";
import { AuthCard, authLinkClass } from "../auth-card";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { next } = await searchParams;
  const nextPath = safeNextPath(typeof next === "string" ? next : null);
  if (await currentUser()) redirect(nextPath ?? "/app");

  return (
    <AuthCard
      title="Sign in"
      description="Welcome back. Your requests and booked jobs are waiting."
      footer={
        <>
          New to TradeQuotes?{" "}
          <Link href="/signup" className={authLinkClass}>
            Create an account
          </Link>
        </>
      }
    >
      <LoginForm next={nextPath} />
    </AuthCard>
  );
}
