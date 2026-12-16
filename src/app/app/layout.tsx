import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell/app-shell";
import { ToastProvider } from "@/components/ui/toast";
import { businessForUser, requireUser } from "@/server/auth/current";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: LayoutProps<"/app">) {
  const user = await requireUser();
  // No business yet is a valid state here: first-run setup renders inside this layout.
  const business = await businessForUser(user.id);

  return (
    <ToastProvider>
      <AppShell businessName={business?.name ?? null} user={{ name: user.name, email: user.email }}>
        {children}
      </AppShell>
    </ToastProvider>
  );
}
