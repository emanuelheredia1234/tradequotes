import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/card";
import { APP_NAME } from "@/lib/defaults";
import { SettingsTabs } from "@/components/settings/settings-tabs";

// Page titles read "Brand · Settings · TradeQuotes"; a nested template replaces the root one, so it names the app itself.
export const metadata: Metadata = { title: { template: `%s · Settings · ${APP_NAME}`, default: "Settings" } };

export default function SettingsLayout({ children }: LayoutProps<"/app/settings">) {
  return (
    <div>
      <PageHeader title="Settings" />
      <SettingsTabs />
      {children}
    </div>
  );
}
