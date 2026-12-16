"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/** Catches unexpected failures below the root layout so the visitor gets a way forward instead of a blank page. */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const reference = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;

  return (
    <main className="flex min-h-[60dvh] flex-col items-center justify-center px-6 py-16 text-center">
      <h1 className="max-w-md text-balance text-2xl font-extrabold tracking-tight text-ink">Something went wrong on our side</h1>
      <p className="mt-3 max-w-md text-[15px] leading-relaxed text-muted">Nothing you entered was lost. Please try again; if it keeps happening, wait a minute and reload the page.</p>
      <Button className="mt-8" onClick={() => retry()}>
        Try again
      </Button>
      {reference ? <p className="mt-6 text-xs text-faint">Reference {reference}</p> : null}
    </main>
  );
}
