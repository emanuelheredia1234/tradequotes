import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { LinkButton } from "@/components/ui/button";
import { HeroVisual } from "./hero-visual";

const POINTS = ["Ads made from your own photos", "Estimates from your own prices", "Set up from your phone"];

export function Hero() {
  return (
    <section className="overflow-hidden">
      <div className="container-page grid items-center gap-12 pb-16 pt-10 sm:pt-14 lg:grid-cols-[1.08fr_0.92fr] lg:gap-10 lg:pb-24 lg:pt-20">
        <div className="animate-rise">
          <p className="inline-flex items-center rounded-full border border-line-strong bg-surface px-3 py-1 text-[13px] font-semibold text-ink-2">For contractors and trade businesses</p>
          <h1 className="mt-5 text-[42px] font-extrabold leading-[1.04] tracking-tight text-ink sm:text-6xl lg:text-[64px]">
            Turn your job photos into <span className="text-brand">booked jobs.</span>
          </h1>
          <p className="mt-5 max-w-xl text-lg leading-relaxed text-ink-2 sm:text-xl sm:leading-relaxed">
            Add your website and a few photos of finished work. TradeQuotes makes the ads, answers every quote request with an instant estimate from your price list, and lets the
            customer book a visit.
          </p>
          <div className="mt-8 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-6">
            <LinkButton href="/signup" size="lg" className="px-7 text-[17px]">
              Start free
              <ArrowRight className="size-5" aria-hidden="true" />
            </LinkButton>
            <Link href="#how" className="inline-flex min-h-11 items-center justify-center text-[15px] font-semibold text-ink-2 underline-offset-4 hover:text-ink hover:underline sm:justify-start">
              See how it works
            </Link>
          </div>
          <ul className="mt-8 flex flex-col gap-2.5 text-[15px] font-medium text-ink-2 sm:flex-row sm:flex-wrap sm:gap-x-6">
            {POINTS.map((point) => (
              <li key={point} className="flex items-center gap-2">
                <Check className="size-[18px] shrink-0 text-ok" strokeWidth={3} aria-hidden="true" />
                {point}
              </li>
            ))}
          </ul>
        </div>
        <HeroVisual />
      </div>
    </section>
  );
}
