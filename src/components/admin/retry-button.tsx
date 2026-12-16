"use client";

import { RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";

/** Queues a failed job again and refreshes the status page. */
export function RetryJobButton({ jobId, type }: { jobId: string; type: string }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  // Stays set once queued: the row only leaves the list when the refresh lands, and a second tap before then would only be refused.
  const [queued, setQueued] = useState(false);

  async function retry() {
    if (pending || queued) return;
    setPending(true);
    try {
      await api(`/api/admin/jobs/${jobId}/retry`, { method: "POST" });
      setQueued(true);
      toast.success(`${type} queued again`);
      router.refresh();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Button size="sm" variant="secondary" onClick={retry} loading={pending} disabled={queued} icon={<RotateCcw className="size-4" aria-hidden="true" />} aria-label={`Retry ${type} job`} className="h-11 sm:h-9">
      {queued ? "Queued" : "Retry"}
    </Button>
  );
}
