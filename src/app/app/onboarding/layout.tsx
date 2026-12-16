import type { Metadata } from "next";
import { APP_NAME } from "@/lib/defaults";

export const metadata: Metadata = { title: { template: `%s · Setup · ${APP_NAME}`, default: "Set up your business" } };

export default function OnboardingLayout({ children }: LayoutProps<"/app/onboarding">) {
  return children;
}
