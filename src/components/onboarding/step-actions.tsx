"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type MouseEvent } from "react";
import { QuickPrices } from "@/components/price-book/quick-prices";
import { buttonClass, Spinner } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import type { PriceBookService } from "@/lib/dto/price-book";
import { cn } from "@/lib/cn";

type MarkedStep = "brand" | "pricing";

function useMarkAndGo() {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  async function go(step: MarkedStep, href: string) {
    if (pending) return;
    setPending(true);
    try {
      await api("/api/app/onboarding/step", { body: { step } });
      router.push(href);
    } catch (err) {
      toast.error(errorText(err));
      setPending(false);
    }
  }
  return { pending, go };
}

/**
 * "Continue" on a step whose completion is not visible in the data. It is a
 * real link, so the unsaved-changes guard of the settings forms still catches
 * it; once let through, the step is recorded and the next one opens.
 */
export function MarkStepLink({ step, href, children }: { step: MarkedStep; href: string; children: string }) {
  const { pending, go } = useMarkAndGo();
  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    void go(step, href);
  }
  return (
    <Link href={href} onClick={onClick} aria-busy={pending || undefined} className={cn(buttonClass({ size: "lg" }), "w-full sm:w-auto", pending && "pointer-events-none opacity-70")}>
      {pending ? <Spinner /> : null}
      {children}
    </Link>
  );
}

/** The trade's starting prices, saved together; saving also moves on to the next step. */
export function PricesStep({ services, next }: { services: PriceBookService[]; next: string }) {
  const { go } = useMarkAndGo();
  return <QuickPrices services={services} saveLabel="Save and continue" onSaved={() => void go("pricing", next)} />;
}
