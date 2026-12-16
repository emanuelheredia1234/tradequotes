"use client";

import { ImageIcon, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Spinner } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/progress";
import { PREVIEW_PHOTO_HEADER, type BrandPreviewRequest } from "@/lib/dto/settings";
import type { BrandKit } from "@/lib/types";

interface Props {
  colors: BrandKit["colors"];
  fontPair: BrandKit["fontPair"];
  tagline: string;
  /** Changes when the logo was uploaded or removed, so the preview is drawn again. */
  logoVersion: string;
}

type Status = { kind: "loading" } | { kind: "ready" } | { kind: "error"; message: string };

const DEBOUNCE_MS = 400;

/**
 * A real ad drawn by the ad engine with the values being edited. Requests are
 * debounced while a colour is dragged, and a newer request cancels the one in
 * flight so the picture always matches the latest values.
 */
export function BrandPreview({ colors, fontPair, tagline, logoVersion }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [withPhoto, setWithPhoto] = useState(true);
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify({ colors, fontPair, tagline, logoVersion, retry });

  useEffect(() => {
    const controller = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(async () => {
      setStatus({ kind: "loading" });
      const cssWidth = box.current?.clientWidth ?? 360;
      const width = Math.min(1080, Math.max(320, Math.round(cssWidth * (window.devicePixelRatio || 1))));
      const body: BrandPreviewRequest = { colors, fontPair, tagline, width };
      try {
        const res = await fetch("/api/app/settings/brand-preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (res.status === 429) {
          const wait = Math.max(1, Number(res.headers.get("retry-after")) || 5);
          setStatus({ kind: "error", message: "The preview is taking a short break. It updates again in a few seconds." });
          retryTimer = setTimeout(() => setRetry((n) => n + 1), wait * 1000);
          return;
        }
        if (res.status === 204) return;
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        // Values changed while the picture downloaded; the newer request draws the one to show.
        if (controller.signal.aborted) return;
        setWithPhoto(res.headers.get(PREVIEW_PHOTO_HEADER) !== "0");
        setSrc(URL.createObjectURL(blob));
        setStatus({ kind: "ready" });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setStatus({ kind: "error", message: "Could not update the preview. Your changes are not affected; check your connection and try again." });
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      clearTimeout(retryTimer);
      controller.abort();
    };
    // `key` covers every value the request sends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Each new picture replaces the last; the old object URL is released with it.
  useEffect(() => () => {
    if (src) URL.revokeObjectURL(src);
  }, [src]);

  const loading = status.kind === "loading";

  return (
    <figure className="space-y-3">
      <div ref={box} className="relative aspect-[4/5] overflow-hidden rounded-xl border border-line bg-sunken shadow-card" aria-busy={loading}>
        {src ? (
          // A blob URL of a server-rendered PNG; next/image cannot optimise it.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="Preview of an ad in your brand colours and fonts" className="size-full object-cover" />
        ) : (
          <Skeleton className="size-full rounded-none" />
        )}
        {loading ? (
          <span className="absolute right-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-full bg-ink/80 px-2.5 py-1 text-xs font-semibold text-white">
            <Spinner className="size-3.5" />
            Updating
          </span>
        ) : null}
      </div>
      <figcaption aria-live="polite" className="space-y-2 text-sm">
        {status.kind === "error" ? (
          <span className="flex items-start gap-2 text-danger">
            <span className="flex-1">{status.message}</span>
            <button type="button" onClick={() => setRetry((n) => n + 1)} className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 font-semibold text-ink hover:bg-sunken">
              <RefreshCw className="size-4" aria-hidden="true" />
              Try again
            </button>
          </span>
        ) : (
          <span className="block text-muted">Drawn by the same engine that makes your ads, with your real name and quote address. Nothing is saved until you tap Save.</span>
        )}
        {!withPhoto ? (
          <span className="flex items-start gap-2 rounded-lg bg-info-soft px-3 py-2 text-info">
            <ImageIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            Your ads show photos of your own work. Add some and this preview uses your best one.
          </span>
        ) : null}
      </figcaption>
    </figure>
  );
}
