"use client";

import Link from "next/link";
import { AlertTriangle, CalendarClock, CheckCircle2, Play, RotateCcw, Send } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/card";
import { Button, Spinner } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import { cn } from "@/lib/cn";
import { AD_STATUS, type AdCard } from "@/lib/dto/ads";

/** Shape of the picture area: stills are made 4:5 for the feed, videos 9:16. */
export function adAspect(kind: AdCard["kind"]): string {
  return kind === "video" ? "aspect-[9/16]" : "aspect-[4/5]";
}

/** What stands in for the picture while it is being made or when it failed. */
function Placeholder({ ad, onRetry, retrying }: { ad: AdCard; onRetry: () => void; retrying: boolean }) {
  if (ad.status === "failed") {
    return (
      <div className="flex size-full flex-col items-center justify-center gap-3 bg-danger-soft p-4 text-center">
        <AlertTriangle className="size-6 text-danger" aria-hidden="true" />
        <p className="text-sm font-semibold text-danger">This ad could not be made.</p>
        <Button size="sm" variant="secondary" onClick={onRetry} loading={retrying} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
          Try again
        </Button>
      </div>
    );
  }
  return (
    <div className="flex size-full flex-col items-center justify-center gap-3 bg-sunken p-4 text-center">
      <Spinner className="size-6 text-muted" />
      <p className="text-sm font-semibold text-ink-2">{ad.status === "queued" ? "Waiting its turn" : ad.kind === "video" ? "Making the video" : "Making the ad"}</p>
      {ad.progress !== null ? <ProgressBar value={ad.progress} label={`Progress of ${ad.style}`} className="w-3/4" /> : null}
    </div>
  );
}

/** One ad in the gallery: the picture (videos play on tap), its layout, state and posts. */
export function AdTile({ ad, onChanged }: { ad: AdCard; onChanged: () => void }) {
  const toast = useToast();
  const [playing, setPlaying] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const href = `/app/ads/${ad.id}`;
  const hasPicture = Boolean(ad.thumbUrl) && (ad.status === "ready" || ad.updating);

  async function retry() {
    setRetrying(true);
    try {
      await api(`/api/app/creatives/${ad.id}`, { method: "POST", body: { action: "rerender" } });
      toast.info("Making this ad again.");
      onChanged();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setRetrying(false);
    }
  }

  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-(--radius-card) border border-line bg-surface shadow-card">
      <div className={cn("relative overflow-hidden bg-sunken", adAspect(ad.kind))}>
        {!hasPicture ? (
          <Placeholder ad={ad} onRetry={retry} retrying={retrying} />
        ) : ad.kind === "video" && playing && ad.mediaUrl ? (
          <video src={ad.mediaUrl} poster={ad.thumbUrl ?? undefined} controls autoPlay playsInline className="size-full bg-ink object-contain" aria-label={`Video ad: ${ad.headline}`} />
        ) : ad.kind === "video" ? (
          <button type="button" onClick={() => setPlaying(true)} className="group block size-full" aria-label={`Play video ad: ${ad.headline}`} disabled={!ad.mediaUrl}>
            {/* eslint-disable-next-line @next/next/no-img-element -- the poster frame is stored at display size. */}
            <img src={ad.thumbUrl ?? ""} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="flex size-14 items-center justify-center rounded-full bg-ink/70 text-white shadow-pop transition-transform group-hover:scale-105">
                <Play className="ml-0.5 size-6 fill-current" aria-hidden="true" />
              </span>
            </span>
          </button>
        ) : (
          <Link href={href} className="block size-full" aria-label={`Open ad: ${ad.headline}`}>
            {/* eslint-disable-next-line @next/next/no-img-element -- the thumbnail is stored at display size. */}
            <img src={ad.thumbUrl ?? ""} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
          </Link>
        )}
        {ad.updating ? (
          <span className="absolute inset-x-2 top-2 flex items-center justify-center gap-2 rounded-full bg-ink/80 px-3 py-1.5 text-xs font-semibold text-white">
            <Spinner className="size-3.5" />
            Updating with your words
          </span>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col gap-2 p-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">{ad.style}</p>
          <Link href={href} className="mt-0.5 line-clamp-2 text-sm font-bold leading-snug text-ink hover:underline">
            {ad.headline || "Untitled ad"}
          </Link>
        </div>
        <div className="mt-auto flex flex-wrap items-center gap-1.5">
          {ad.status !== "ready" ? <Badge tone={AD_STATUS[ad.status].tone}>{AD_STATUS[ad.status].label}</Badge> : null}
          {ad.status === "ready" && ad.approved ? (
            <Badge tone="ok">
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              Approved
            </Badge>
          ) : null}
          {ad.scheduled ? (
            <Badge tone="info">
              <CalendarClock className="size-3.5" aria-hidden="true" />
              {ad.scheduled} scheduled
            </Badge>
          ) : null}
          {ad.posted ? (
            <Badge tone="neutral">
              <Send className="size-3.5" aria-hidden="true" />
              Posted {ad.posted === 1 ? "once" : `${ad.posted} times`}
            </Badge>
          ) : null}
        </div>
      </div>
    </li>
  );
}
