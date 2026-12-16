"use client";

import { AlertCircle, Clapperboard, ImageIcon, Play, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, LinkButton } from "@/components/ui/button";
import { Badge, Card, CardBody, Notice } from "@/components/ui/card";
import { ProgressBar, Skeleton } from "@/components/ui/progress";
import { usePoll } from "@/components/ui/use-poll";
import { ApiError, api, errorText } from "@/lib/client/api";
import type { AdCard, CampaignCard } from "@/lib/dto/ads";
import { plural } from "@/lib/format";
import { StepFooter } from "./setup-frame";
import { setupStepPath } from "./types";

interface Props {
  /** The newest set of ads, or null before the first. */
  campaign: CampaignCard | null;
  photoCount: number;
  videoAvailable: boolean;
  back: string | null;
  next: string;
}

const IMAGES = 6;
const VIDEOS = 2;
const working = (c: CampaignCard | null) => c !== null && (c.status === "planning" || c.status === "rendering");

function AdTile({ ad }: { ad: AdCard }) {
  const done = ad.status === "ready" && ad.thumbUrl;
  const body = (
    <div className="relative aspect-[4/5] overflow-hidden rounded-xl border border-line bg-sunken">
      {done ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={ad.thumbUrl ?? ""} alt={`${ad.kind === "video" ? "Video ad" : "Ad"}: ${ad.headline}`} className="size-full object-cover" loading="lazy" />
      ) : ad.status === "failed" ? (
        <div className="flex size-full flex-col items-center justify-center gap-2 p-3 text-center text-sm text-danger">
          <AlertCircle className="size-5" aria-hidden="true" />
          This ad could not be made
        </div>
      ) : (
        <>
          <Skeleton className="size-full rounded-none" />
          <div className="absolute inset-x-3 bottom-3 space-y-1.5">
            <p className="text-xs font-semibold text-ink-2">{ad.status === "rendering" ? "Making…" : "Waiting"}</p>
            <ProgressBar value={ad.progress ?? (ad.status === "rendering" ? 10 : 0)} label={`Making the ${ad.kind === "video" ? "video" : "ad"} "${ad.headline}"`} />
          </div>
        </>
      )}
      {ad.kind === "video" ? (
        <span className={done ? "absolute bottom-2 right-2" : "absolute left-2 top-2"}>
          <Badge className="bg-ink/80 text-white">
            <Play className="size-3" aria-hidden="true" />
            Video
          </Badge>
        </span>
      ) : null}
    </div>
  );
  return (
    <li>
      {done && ad.mediaUrl ? (
        <a href={ad.mediaUrl} target="_blank" rel="noopener" className="block rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--brand)">
          {body}
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      ) : (
        body
      )}
      <p className="mt-1.5 line-clamp-2 text-sm font-medium leading-snug text-ink">{ad.headline}</p>
      <p className="text-xs text-muted">{ad.style}</p>
    </li>
  );
}

/** The last step: make the first set of ads and watch them appear. */
export function AdsStep({ campaign: initial, photoCount, videoAvailable, back, next }: Props) {
  const router = useRouter();
  const [campaign, setCampaign] = useState(initial);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  usePoll<{ campaign: CampaignCard }>(campaign ? `/api/app/campaigns/${campaign.id}` : null, {
    enabled: working(campaign),
    intervalMs: 2000,
    maxIntervalMs: 6000,
    done: (data) => !working(data.campaign),
    onData: (data) => {
      setCampaign(data.campaign);
      if (!working(data.campaign)) router.refresh();
    },
  });

  async function start() {
    setStarting(true);
    setError(null);
    try {
      const reply = await api<{ campaign: CampaignCard }>("/api/app/campaigns", { body: { images: IMAGES, videos: videoAvailable ? VIDEOS : 0 } });
      setCampaign(reply.campaign);
      router.refresh();
    } catch (err) {
      // A set already being made is shown instead of starting another.
      if (err instanceof ApiError && err.status === 409) router.refresh();
      setError(errorText(err));
    } finally {
      setStarting(false);
    }
  }

  const busy = working(campaign);
  const ready = campaign?.status === "ready";
  const failed = campaign?.status === "failed";

  return (
    <div className="space-y-6">
      {!campaign || failed ? (
        <Card>
          <CardBody className="space-y-5 sm:p-7">
            <div className="flex items-start gap-4">
              <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-brand-soft text-brand-strong">
                <Sparkles className="size-6" aria-hidden="true" />
              </span>
              <div>
                <p className="text-lg font-bold text-ink">
                  {plural(IMAGES, "image ad")}
                  {videoAvailable ? ` and ${plural(VIDEOS, "short video")}` : ""}
                </p>
                <p className="mt-1 text-[15px] leading-relaxed text-muted">
                  Made from your photos, in your colours, each with your quote page address so customers can ask for a price. Nothing is posted until you choose to.
                </p>
              </div>
            </div>
            {photoCount === 0 ? (
              <Notice tone="warn" title="No photos of your work yet">
                Ads made without photos can only use text. They look much better with a few photos of finished jobs.{" "}
                <Link href={setupStepPath("photos")} className="font-semibold underline underline-offset-4">
                  Add photos
                </Link>
              </Notice>
            ) : null}
            {failed ? <Notice tone="danger">{campaign?.note ?? "These ads could not be made. Try again."}</Notice> : null}
            {error ? <Notice tone="danger">{error}</Notice> : null}
            <Button size="lg" onClick={start} loading={starting} className="w-full sm:w-auto" icon={<Sparkles className="size-[18px]" aria-hidden="true" />}>
              {failed ? "Try again" : "Make my first ads"}
            </Button>
          </CardBody>
        </Card>
      ) : null}

      {campaign && !failed ? (
        <section aria-labelledby="ads-progress-title" className="space-y-5">
          <div className="rounded-(--radius-card) border border-line bg-surface p-5 shadow-card">
            <div aria-live="polite">
              <h2 id="ads-progress-title" className="text-base font-bold text-ink">
                {ready ? "Your ads are ready" : "Making your ads"}
              </h2>
              <p className="mt-0.5 text-sm text-muted">
                {ready
                  ? `${plural(campaign.progress.ready, "ad")} ready${campaign.progress.failed ? `, ${campaign.progress.failed} could not be made` : ""}. Tap one to see it full size.`
                  : `${(campaign.progress.step ?? "Working").replace(/\.$/, "")}. ${campaign.progress.ready} of ${campaign.progress.total || IMAGES} ready.`}
              </p>
            </div>
            {busy ? <ProgressBar value={campaign.progress.pct} label="Making your ads" className="mt-3" /> : null}
            {busy ? (
              <p className="mt-3 flex items-start gap-2 text-sm text-muted">
                <Clapperboard className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                Image ads take seconds; videos take a minute or two. You can leave this page and come back.
              </p>
            ) : null}
            {campaign.note ? <p className="mt-3 text-sm text-warn">{campaign.note}</p> : null}
          </div>

          {campaign.ads.length ? (
            <ul className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 lg:grid-cols-4">
              {campaign.ads.map((ad) => (
                <AdTile key={ad.id} ad={ad} />
              ))}
            </ul>
          ) : (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" aria-hidden="true">
              {Array.from({ length: 4 }, (_, i) => (
                <li key={i}>
                  <Skeleton className="aspect-[4/5] rounded-xl" />
                </li>
              ))}
            </ul>
          )}

          {ready ? (
            <div className="flex flex-col gap-3 rounded-(--radius-card) bg-sunken p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="flex items-start gap-2 text-sm text-ink-2">
                <ImageIcon className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
                Edit the words, try other formats and post them from the Ads page.
              </p>
              <LinkButton href="/app/ads" variant="secondary" className="shrink-0">
                See them in Ads
              </LinkButton>
            </div>
          ) : null}
        </section>
      ) : null}

      <StepFooter back={back} skip={campaign ? null : next}>
        {campaign ? (
          <LinkButton href={next} size="lg" className="w-full sm:w-auto">
            {busy ? "Continue while they finish" : "Continue"}
          </LinkButton>
        ) : null}
      </StepFooter>
    </div>
  );
}
