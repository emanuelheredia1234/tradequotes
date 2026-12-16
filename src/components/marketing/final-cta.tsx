import { ArrowRight } from "lucide-react";
import { LinkButton } from "@/components/ui/button";

export function FinalCta() {
  return (
    <section className="py-16 sm:py-24">
      <div className="container-page">
        <div className="relative overflow-hidden rounded-3xl bg-brand-strong px-6 py-12 text-center text-white sm:px-10 sm:py-16">
          <div className="absolute -right-16 -top-24 size-72 rounded-full bg-white/10" aria-hidden="true" />
          <div className="absolute -bottom-28 -left-10 size-80 rounded-full bg-black/10" aria-hidden="true" />
          <div className="relative">
            <h2 className="mx-auto max-w-2xl text-3xl font-extrabold tracking-tight sm:text-5xl sm:leading-[1.08]">Your next job is already in your camera roll.</h2>
            {/* Bold and white: anything lighter or thinner on the orange falls below readable contrast. */}
            <p className="mx-auto mt-4 max-w-xl text-xl font-bold leading-relaxed text-white">Add your website and a few photos of finished work, and see the first ads built from them.</p>
            <LinkButton href="/signup" variant="dark" size="lg" className="mt-8 px-8 text-[17px]">
              Start free
              <ArrowRight className="size-5" aria-hidden="true" />
            </LinkButton>
          </div>
        </div>
      </div>
    </section>
  );
}
