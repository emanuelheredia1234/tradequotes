import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { StatusView } from "@/components/admin/status-view";
import { PageHeader } from "@/components/ui/card";
import { isAdmin, requireUser } from "@/server/auth/current";
import { systemStatus } from "@/server/admin/status";

export const metadata: Metadata = { title: "System status" };
export const dynamic = "force-dynamic";

/** Operator only: anyone else gets the same page as a link that does not exist. */
export default async function AdminPage() {
  const user = await requireUser("/app/admin");
  if (!isAdmin(user)) notFound();
  const status = await systemStatus();
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="System status" description="For the person running this installation. Times are in UTC." />
      <StatusView status={status} />
    </div>
  );
}
