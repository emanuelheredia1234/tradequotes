"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { LeadDetail } from "@/lib/dto/leads";

/** The customer's own photos. Private: served only to the signed-in owner, never used in ads. */
export function PhotoGrid({ photos }: { photos: LeadDetail["photos"] }) {
  const [open, setOpen] = useState<number | null>(null);
  const current = open === null ? null : photos[open];
  return (
    <>
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {photos.map((photo, i) => (
          <li key={photo.id}>
            <button
              type="button"
              onClick={() => setOpen(i)}
              className="block aspect-square w-full overflow-hidden rounded-(--radius-control) border border-line bg-sunken focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-(--brand)/30"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- private files behind the owner's session; the image optimiser would fetch them without it. */}
              <img src={photo.thumbUrl} alt={`Customer photo ${i + 1}, open full size`} loading="lazy" className="size-full object-cover" />
            </button>
          </li>
        ))}
      </ul>
      <Dialog open={current !== null} onClose={() => setOpen(null)} title={`Photo ${(open ?? 0) + 1} of ${photos.length}`} size="lg">
        {current ? (
          <div className="space-y-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- see above */}
            <img src={current.url} alt={`Customer photo ${(open ?? 0) + 1}`} className="mx-auto max-h-[65dvh] w-auto rounded-(--radius-control) object-contain" />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-2">
                <Button variant="secondary" disabled={open === 0} onClick={() => setOpen((i) => (i === null ? i : i - 1))}>
                  Previous
                </Button>
                <Button variant="secondary" disabled={open === photos.length - 1} onClick={() => setOpen((i) => (i === null ? i : i + 1))}>
                  Next
                </Button>
              </div>
              <a href={current.url} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center gap-1.5 text-sm font-semibold text-ink underline decoration-line-strong underline-offset-4">
                <ExternalLink className="size-4" aria-hidden="true" />
                Open original
              </a>
            </div>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
