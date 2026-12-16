import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Card } from "@/components/ui/card";
import { TIMEZONES } from "@/lib/defaults";
import { businessForUser, requireUser } from "@/server/auth/current";
import { GENERAL_TRADE, listPacks } from "@/server/trades";
import { SetupForm } from "./setup-form";

export const metadata: Metadata = { title: "Set up your business" };
export const dynamic = "force-dynamic";

export default async function SetupPage() {
  const user = await requireUser("/app/setup");
  if (await businessForUser(user.id)) redirect("/app");

  const trades = listPacks().map((pack) => ({ id: pack.id, name: pack.id === GENERAL_TRADE ? "Not sure / other" : pack.name }));
  const firstName = user.name.trim().split(/\s+/)[0];

  return (
    <div className="mx-auto max-w-xl">
      <h1 className="text-[28px] font-extrabold leading-tight tracking-tight text-ink sm:text-3xl">{firstName ? `Welcome, ${firstName}.` : "Welcome."} Tell us about your business.</h1>
      <p className="mt-2 text-[15px] leading-relaxed text-muted">This takes about a minute, and everything here can be changed later.</p>
      <Card className="mt-6 p-5 sm:p-7">
        <SetupForm trades={trades} defaultTrade={GENERAL_TRADE} timezones={TIMEZONES} />
      </Card>
    </div>
  );
}
