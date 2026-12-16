"use client";

import { Download, RotateCcw } from "lucide-react";
import { Button, Spinner, buttonClass } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { ProgressBar } from "@/components/ui/progress";
import { Segmented } from "@/components/ui/tabs";
import type { AdDetail } from "@/lib/dto/ads";
import type { CreativeFormat } from "@/lib/types";

/** Tallest the preview may be, so a 9:16 ad still fits beside the editor on a laptop screen. */
const MAX_PREVIEW_HEIGHT = 640;

interface Props {
  ad: AdDetail;
  format: CreativeFormat;
  onFormat: (format: CreativeFormat) => void;
  /** The chosen shape is being made right now. */
  loading: boolean;
  error: string | null;
  onRetryFormat: () => void;
}

/** "kitchens-built-to-last": downloads are named after the ad, so several saved ads can be told apart. */
function fileName(ad: AdDetail): string {
  const slug = ad.headline
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48)
    .replace(/-$/, "");
  return slug || "ad";
}

function Frame({ width, height, children }: { width: number; height: number; children: React.ReactNode }) {
  return (
    <div
      className="relative mx-auto w-full overflow-hidden rounded-(--radius-card) border border-line bg-sunken shadow-card"
      style={{ aspectRatio: `${width} / ${height}`, maxWidth: `min(100%, ${Math.round((MAX_PREVIEW_HEIGHT * width) / height)}px)` }}
    >
      {children}
    </div>
  );
}

function Working({ ad }: { ad: AdDetail }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-ink/55 p-6 text-center text-white" aria-live="polite">
      <Spinner className="size-7" />
      <p className="text-sm font-semibold">{ad.status === "queued" ? "Waiting its turn to be made" : ad.updating ? "Updating the ad with your words" : "Making the ad"}</p>
      {ad.progress !== null ? <ProgressBar value={ad.progress} label="Progress" className="w-2/3 bg-white/25" /> : null}
    </div>
  );
}

/** The ad as large as the screen allows, in the chosen shape, with its download. */
export function AdPreview({ ad, format, onFormat, loading, error, onRetryFormat }: Props) {
  const working = ad.status === "queued" || ad.status === "rendering";

  if (ad.kind === "video") {
    return (
      <div className="space-y-3">
        <Frame width={9} height={16}>
          {ad.mediaUrl && (ad.status === "ready" || ad.updating) ? (
            <video key={ad.mediaUrl} src={ad.mediaUrl} poster={ad.posterUrl ?? undefined} controls playsInline preload="metadata" className="size-full bg-ink object-contain" aria-label={`Video ad: ${ad.headline}`} />
          ) : null}
          {working ? <Working ad={ad} /> : null}
          {ad.status === "failed" ? <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm font-semibold text-danger">This video could not be made.</div> : null}
        </Frame>
        <p className="text-center text-sm text-muted">
          Story and Reel shape, 9:16{ad.durationSeconds ? ` · ${ad.durationSeconds} seconds with music` : ""}. Every video platform takes it.
        </p>
        {ad.mediaUrl && ad.status === "ready" ? (
          <a href={ad.mediaUrl} download={`${fileName(ad)}.mp4`} className={buttonClass({ variant: "secondary", full: true })}>
            <Download className="size-4" aria-hidden="true" />
            Download video
          </a>
        ) : null}
      </div>
    );
  }

  const current = ad.formats.find((f) => f.format === format) ?? ad.formats[0];
  const shown = current?.url ?? null;
  return (
    <div className="space-y-3">
      <Segmented
        label="Ad shape"
        value={format}
        onChange={onFormat}
        options={ad.formats.map((f) => ({ value: f.format, label: f.name }))}
        // Six shapes do not fit one row on a phone; a grid keeps every one in view and each tap target 44 px tall.
        className="max-sm:mx-0 max-sm:grid max-sm:grid-cols-3 max-sm:gap-1.5 max-sm:px-0 sm:flex-wrap max-sm:[&>button]:h-11 max-sm:[&>button]:justify-center max-sm:[&>button]:px-2"
      />
      <Frame width={current.width} height={current.height}>
        {shown ? (
          // eslint-disable-next-line @next/next/no-img-element -- the rendition is already the exact size it is shown at.
          <img src={shown} alt={`${ad.headline}, ${current.name}`} className="size-full object-contain" />
        ) : null}
        {working ? (
          <Working ad={ad} />
        ) : loading ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center" aria-live="polite">
            <Spinner className="size-7 text-muted" />
            <p className="text-sm font-semibold text-ink-2">Making the {current.name} version</p>
            <p className="text-sm text-muted">A few seconds. It is kept for next time.</p>
          </div>
        ) : null}
        {ad.status === "failed" ? <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm font-semibold text-danger">This ad could not be made.</div> : null}
      </Frame>
      {error && !loading ? (
        <Notice tone="danger">
          <p>{error}</p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={onRetryFormat} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
            Try again
          </Button>
        </Notice>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">
          {current.width} × {current.height} · {current.use}
        </p>
        {shown && ad.status === "ready" ? (
          <a href={shown} download={`${fileName(ad)}-${current.format}.jpg`} className={buttonClass({ variant: "secondary", size: "sm", className: "h-11 sm:h-9" })}>
            <Download className="size-4" aria-hidden="true" />
            Download {current.name}
          </a>
        ) : null}
      </div>
    </div>
  );
}
