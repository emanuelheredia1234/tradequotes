"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, ImageIcon, Megaphone, Plus } from "lucide-react";
import { useCallback, useState } from "react";
import { Button, LinkButton } from "@/components/ui/button";
import { Badge, Card, EmptyState, Notice } from "@/components/ui/card";
import { ProgressBar } from "@/components/ui/progress";
import { usePoll } from "@/components/ui/use-poll";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import type { AdsOverview, CampaignCard } from "@/lib/dto/ads";
import { AdTile } from "./ad-tile";
import { NewAdsDialog } from "./new-ads-dialog";

const CAMPAIGN_STATUS: Record<CampaignCard["status"], { label: string; tone: "neutral" | "info" | "ok" | "danger" }> = {
  planning: { label: "Planning", tone: "info" },
  rendering: { label: "Being made", tone: "info" },
  ready: { label: "Ready", tone: "ok" },
  failed: { label: "Not made", tone: "danger" },
};

function CampaignSection({ campaign, onChanged, onRetry }: { campaign: CampaignCard; onChanged: () => void; onRetry: () => void }) {
  const working = campaign.status === "planning" || campaign.status === "rendering";
  const images = campaign.ads.filter((a) => a.kind === "image");
  const videos = campaign.ads.filter((a) => a.kind === "video");
  const headingId = `campaign-${campaign.id}`;
  return (
    <section aria-labelledby={headingId} className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={headingId} className="text-lg font-bold tracking-tight text-ink">
              {campaign.name}
            </h2>
            <Badge tone={CAMPAIGN_STATUS[campaign.status].tone}>{CAMPAIGN_STATUS[campaign.status].label}</Badge>
          </div>
          <p className="mt-0.5 text-sm text-muted">
            Made {campaign.createdLabel}
            {campaign.progress.total ? ` · ${campaign.progress.ready} of ${campaign.progress.total} ready` : ""}
          </p>
        </div>
      </div>
      {working ? (
        <div className="rounded-(--radius-card) border border-line bg-surface p-4 shadow-card" aria-live="polite">
          <div className="flex items-center justify-between gap-3 text-sm">
            <p className="font-semibold text-ink">{campaign.progress.step}</p>
            <p className="tabular text-muted">{campaign.progress.pct}%</p>
          </div>
          <ProgressBar value={campaign.progress.pct} label={`Progress of ${campaign.name}`} className="mt-2" />
          <p className="mt-2 text-sm text-muted">You can leave this page. The ads keep being made and wait here for you.</p>
        </div>
      ) : null}
      {campaign.status === "failed" ? (
        <Notice tone="danger" title="These ads could not be made">
          <p>{campaign.note}</p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={onRetry}>
            Make new ads
          </Button>
        </Notice>
      ) : campaign.note ? (
        <Notice tone="warn">{campaign.note}</Notice>
      ) : null}
      {campaign.strategy && !working ? <p className="max-w-3xl text-sm text-ink-2">{campaign.strategy}</p> : null}
      {images.length ? (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4" aria-label={`Image ads in ${campaign.name}`}>
          {images.map((ad) => (
            <AdTile key={ad.id} ad={ad} onChanged={onChanged} />
          ))}
        </ul>
      ) : null}
      {videos.length ? (
        <>
          <h3 className="pt-1 text-sm font-bold text-ink">Videos</h3>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-5" aria-label={`Video ads in ${campaign.name}`}>
            {videos.map((ad) => (
              <AdTile key={ad.id} ad={ad} onChanged={onChanged} />
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

/** The ads made from the contractor's photos, newest set first, kept up to date while any are still being made. */
export function AdsGallery({ initial }: { initial: AdsOverview }) {
  const toast = useToast();
  const [overview, setOverview] = useState(initial);
  const [dialogOpen, setDialogOpen] = useState(false);

  usePoll<{ overview: AdsOverview }>("/api/app/campaigns", {
    enabled: overview.busy,
    intervalMs: 2000,
    maxIntervalMs: 6000,
    onData: (data) => setOverview(data.overview),
    done: (data) => !data.overview.busy,
  });

  const reload = useCallback(async () => {
    try {
      const data = await api<{ overview: AdsOverview }>("/api/app/campaigns");
      setOverview(data.overview);
    } catch (err) {
      toast.error(errorText(err));
    }
  }, [toast]);

  function created(campaign: CampaignCard) {
    setDialogOpen(false);
    setOverview((current) => ({ ...current, busy: true, campaigns: [campaign, ...current.campaigns.filter((c) => c.id !== campaign.id)] }));
    toast.success("Your ads are being made.");
  }

  const busy = overview.campaigns.some((c) => c.status === "planning" || c.status === "rendering");
  const makeButton = (
    <Button onClick={() => setDialogOpen(true)} disabled={busy} icon={<Plus className="size-4" aria-hidden="true" />}>
      Make new ads
    </Button>
  );

  return (
    <div className="space-y-8">
      {overview.campaigns.length ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">{busy ? "New ads are being made. You can start another set once they are done." : "Open an ad to change its words, see it in other shapes and post it."}</p>
            {makeButton}
          </div>
          {overview.campaigns.map((campaign) => (
            <CampaignSection key={campaign.id} campaign={campaign} onChanged={reload} onRetry={() => setDialogOpen(true)} />
          ))}
        </>
      ) : (
        <Card>
          <EmptyState icon={<Megaphone className="size-6" aria-hidden="true" />} title="No ads yet" action={makeButton}>
            Image and video ads made from your photos of finished work, in your colours, each pointing to your quote page. The first set takes about a minute.
          </EmptyState>
          {overview.photoCount === 0 ? (
            <div className="flex items-start gap-3 border-t border-line px-5 py-4 text-sm text-muted">
              <ImageIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <p>You have not added photos of your work yet. Ads can still be made from your brand and words, but real jobs get far more attention.</p>
            </div>
          ) : null}
        </Card>
      )}
      {overview.archivedCount ? (
        <p className="text-sm">
          <Link href="/app/ads?archived=1" className="inline-flex min-h-11 items-center gap-2 font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">
            <Archive className="size-4" aria-hidden="true" />
            Archived ads ({overview.archivedCount})
          </Link>
        </p>
      ) : null}
      <NewAdsDialog open={dialogOpen} onClose={() => setDialogOpen(false)} overview={overview} onCreated={created} />
    </div>
  );
}

/** Ads the contractor put away, with a way back. */
export function ArchivedGallery({ ads }: { ads: AdsOverview["campaigns"][number]["ads"] }) {
  const router = useRouter();
  if (!ads.length) {
    return (
      <Card>
        <EmptyState icon={<Archive className="size-6" aria-hidden="true" />} title="No archived ads" action={<LinkButton href="/app/ads" variant="secondary">Back to your ads</LinkButton>}>
          Ads you archive leave the gallery and wait here. Open one to restore it.
        </EmptyState>
      </Card>
    );
  }
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4" aria-label="Archived ads">
      {ads.map((ad) => (
        <AdTile key={ad.id} ad={ad} onChanged={() => router.refresh()} />
      ))}
    </ul>
  );
}
