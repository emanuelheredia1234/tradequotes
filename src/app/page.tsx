import { Control } from "@/components/marketing/control";
import { Faq } from "@/components/marketing/faq";
import { Features } from "@/components/marketing/features";
import { FinalCta } from "@/components/marketing/final-cta";
import { Hero } from "@/components/marketing/hero";
import { HowItWorks } from "@/components/marketing/how-it-works";
import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";

// The hosting health check requests this page, so it must render without the
// database or anything else from the request: any such use fails the build.
export const dynamic = "error";

export default function HomePage() {
  return (
    <>
      <SiteHeader />
      <main>
        <Hero />
        <HowItWorks />
        <Features />
        <Control />
        <Faq />
        <FinalCta />
      </main>
      <SiteFooter />
    </>
  );
}
