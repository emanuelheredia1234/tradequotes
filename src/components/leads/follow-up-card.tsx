"use client";

import { useState } from "react";
import { BellOff, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import type { FollowUpState } from "@/lib/dto/leads";

/** The next automatic follow-up email for this request, and the way to stop them. */
export function FollowUpCard({ leadId, name, initial }: { leadId: string; name: string; initial: FollowUpState }) {
  const toast = useToast();
  const [state, setState] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!state.next && !state.stoppedReason) return null;

  async function stop() {
    setPending(true);
    setError(null);
    try {
      const result = await api<{ followUps: FollowUpState }>(`/api/app/leads/${leadId}/follow-ups/stop`, { method: "POST" });
      setState(result.followUps);
      setConfirming(false);
      toast.success("Follow-up emails stopped");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <CardHeader title="Follow-up emails" />
      <CardBody className="space-y-3 text-[15px]">
        {state.next ? (
          <>
            <p className="flex items-start gap-3">
              <Clock className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
              <span>
                <span className="font-semibold text-ink">{state.next.stepLabel}</span>
                <span className="block text-ink-2">{state.next.atLabel}</span>
                {state.queued > 1 ? <span className="block text-sm text-muted">{state.queued - 1} more after that, unless they book.</span> : null}
              </span>
            </p>
            <Button variant="secondary" full onClick={() => setConfirming(true)} icon={<BellOff className="size-4" aria-hidden="true" />}>
              Stop follow-ups
            </Button>
          </>
        ) : (
          <p className="flex items-start gap-3 text-ink-2">
            <BellOff className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
            <span>Stopped. {state.stoppedReason}</span>
          </p>
        )}
      </CardBody>
      <Dialog
        open={confirming}
        onClose={() => !pending && setConfirming(false)}
        title="Stop the follow-up emails?"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={pending}>
              Keep them
            </Button>
            <Button loading={pending} onClick={stop}>
              Stop follow-ups
            </Button>
          </>
        }
      >
        <p className="text-[15px] leading-relaxed text-ink-2">{name} gets no more automatic reminders about this estimate. This cannot be turned back on for this request.</p>
        {error ? <Notice tone="danger" className="mt-3">{error}</Notice> : null}
      </Dialog>
    </Card>
  );
}
