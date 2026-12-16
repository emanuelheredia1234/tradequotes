import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";

export default function LegalLayout({ children }: LayoutProps<"/">) {
  return (
    <>
      <SiteHeader />
      <main className="container-page py-10 sm:py-16">{children}</main>
      <SiteFooter />
    </>
  );
}
