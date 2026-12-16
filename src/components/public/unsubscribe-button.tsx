"use client";

import { CheckCircle2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";

/**
 * Posts to the one-click endpoint. Without JavaScript the form posts there
 * directly and the browser shows its plain-text confirmation.
 */
export function UnsubscribeButton({ action, label, doneTitle, doneText }: { action: string; label: string; doneTitle: string; doneText: string }) {
  const [state, setState] = useState<"idle" | "pending" | "done" | "error">("idle");
  const [error, setError] = useState("");

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state === "pending") return;
    setState("pending");
    try {
      const res = await fetch(action, { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
      if (!res.ok) {
        setError(res.status === 404 ? "This link is no longer valid." : "That did not go through. Please try again in a moment.");
        setState("error");
        return;
      }
      setState("done");
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
      setState("error");
    }
  }

  return (
    <div aria-live="polite">
      {state === "done" ? (
        <div role="status" className="flex gap-3 rounded-(--radius-control) bg-ok-soft p-4 text-left">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-ok" aria-hidden="true" />
          <div>
            <p className="font-bold text-ink">{doneTitle}</p>
            <p className="mt-0.5 text-[15px] text-ink-2">{doneText}</p>
          </div>
        </div>
      ) : (
        <form method="post" action={action} onSubmit={onSubmit}>
          <input type="hidden" name="List-Unsubscribe" value="One-Click" />
          {state === "error" ? (
            <Notice tone="danger" className="mb-3 text-left">
              {error}
            </Notice>
          ) : null}
          <Button type="submit" size="lg" full loading={state === "pending"}>
            {label}
          </Button>
        </form>
      )}
    </div>
  );
}
