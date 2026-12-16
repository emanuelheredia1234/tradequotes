"use client";

import { useEffect, useRef, useState } from "react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Textarea } from "@/components/ui/field";
import { api, errorText } from "@/lib/client/api";
import { NOTES_MAX } from "@/lib/dto/leads";

type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "failed"; message: string };

/** Typing pauses this long before the notes save on their own. */
const AUTOSAVE_MS = 1500;

/**
 * Private notes that save on their own, so nothing needs a button on a phone.
 * Saves run one after another, so an older text can never land after a newer one.
 */
export function NotesCard({ leadId, notes }: { leadId: string; notes: string }) {
  const [value, setValue] = useState(notes);
  const [state, setState] = useState<SaveState>({ kind: "idle" });
  const saved = useRef(notes);
  const latest = useRef(notes);
  const running = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function save(): Promise<void> {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    // Wait for a save in flight, then send whatever is newest.
    while (running.current) await running.current;
    const sending = latest.current;
    if (sending === saved.current) return;
    setState({ kind: "saving" });
    running.current = api(`/api/app/leads/${leadId}`, { method: "PATCH", body: { notes: sending } })
      .then(() => {
        saved.current = sending;
        setState(latest.current === sending ? { kind: "saved" } : { kind: "idle" });
      })
      .catch((err: unknown) => setState({ kind: "failed", message: errorText(err) }))
      .finally(() => {
        running.current = null;
      });
    await running.current;
  }

  // Leaving the page with unsaved text: send it with keepalive so it survives the navigation.
  useEffect(() => {
    const flush = () => {
      if (latest.current === saved.current) return;
      void fetch(`/api/app/leads/${leadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: latest.current }),
        credentials: "same-origin",
        keepalive: true,
      });
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      if (timer.current) clearTimeout(timer.current);
      flush();
    };
  }, [leadId]);

  const left = NOTES_MAX - value.length;

  return (
    <Card>
      <CardHeader title={<label htmlFor="lead-notes">Private notes</label>} description="Only you see these." />
      <CardBody>
        <Textarea
          id="lead-notes"
          value={value}
          onChange={(e) => {
            const next = e.target.value;
            setValue(next);
            latest.current = next;
            if (state.kind !== "saving") setState({ kind: "idle" });
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => void save(), AUTOSAVE_MS);
          }}
          onBlur={() => void save()}
          rows={4}
          maxLength={NOTES_MAX}
          placeholder="Gate code, what you talked about on the phone, materials to check"
          invalid={state.kind === "failed"}
          aria-describedby="lead-notes-status"
        />
        <div className="mt-1.5 flex items-start justify-between gap-3 text-sm">
          <p id="lead-notes-status" aria-live="polite" className="min-h-5">
            {state.kind === "saving" ? <span className="text-muted">Saving</span> : null}
            {state.kind === "saved" ? <span className="font-medium text-ok">Saved</span> : null}
            {state.kind === "failed" ? <span className="font-medium text-danger">Not saved. {state.message} Tap outside the box to try again.</span> : null}
          </p>
          {/* Pasting more than fits is cut off by the browser; saying so beats a silently shortened note. */}
          {left <= 500 ? (
            <p className={left === 0 ? "shrink-0 font-medium text-warn" : "shrink-0 text-muted"}>{left === 0 ? "Note is full" : `${left.toLocaleString("en-US")} characters left`}</p>
          ) : null}
        </div>
      </CardBody>
    </Card>
  );
}
