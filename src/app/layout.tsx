import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "./globals.css";
import { APP_NAME } from "@/lib/defaults";

export const metadata: Metadata = {
  title: { default: `${APP_NAME} — Ads, instant quotes and booked jobs for contractors`, template: `%s · ${APP_NAME}` },
  description:
    "Turn your job photos into social media ads, answer every quote request with an instant estimate, and let customers book a visit. Built for contractors and trade businesses.",
  applicationName: APP_NAME,
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0c1524",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full">
      <body className="min-h-full">{children}</body>
    </html>
  );
}
