"use client";

import { useState } from "react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Textarea } from "@/components/ui/field";
import { api } from "@/lib/client/api";

type SaveState = "idle" | "saving" | "saved" | "failed";

/** Private notes that save when the field loses focus, so nothing needs a button on a phone. */
export function NotesCard({ leadId, notes }: { leadId: string; notes: string }) {
  const [value, setValue] = useState(notes);
  const [state, setState] = useState<SaveState>("idle");
  const [saved, setSaved] = useState(notes);

  async function save() {
    if (value === saved) return;
    const sending = value;
    setState("saving");
    try {
      await api(`/api/app/leads/${leadId}`, { method: "PATCH", body: { notes: sending } });
      setSaved(sending);
      setState("saved");
    } catch {
      setState("failed");
    }
  }

  return (
    <Card>
      <CardHeader title={<label htmlFor="lead-notes">Private notes</label>} description="Only you see these." />
      <CardBody>
        <Textarea
          id="lead-notes"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (state !== "saving") setState("idle");
          }}
          onBlur={save}
          rows={4}
          maxLength={5000}
          placeholder="Gate code, what you talked about on the phone, materials to check"
          invalid={state === "failed"}
          aria-describedby="lead-notes-status"
        />
        <p id="lead-notes-status" aria-live="polite" className="mt-1.5 min-h-5 text-sm">
          {state === "saving" ? <span className="text-muted">Saving</span> : null}
          {state === "saved" ? <span className="font-medium text-ok">Saved</span> : null}
          {state === "failed" ? <span className="font-medium text-danger">Not saved. Check your connection, then tap outside the box to try again.</span> : null}
          {state === "idle" && value !== saved ? <span className="text-muted">Saves when you tap outside the box</span> : null}
        </p>
      </CardBody>
    </Card>
  );
}
