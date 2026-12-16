"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, ArchiveRestore, ArrowLeft, CheckCircle2, RotateCcw, Send } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { usePoll } from "@/components/ui/use-poll";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import { AD_STATUS, type AdDetail } from "@/lib/dto/ads";
import type { CreativeFormat } from "@/lib/types";
import { AdPreview } from "./ad-preview";
import { PictureWordsCard, PostTextCard } from "./ad-text-editor";
import { PlatformResults, PostActions, PostStatusBadges } from "./post-item";
import { PublishDialog } from "./publish-dialog";

type Action = "approve" | "unapprove" | "archive" | "unarchive" | "rerender";

const isWorking = (ad: AdDetail) => ad.status === "queued" || ad.status === "rendering";
const hasMovingPost = (ad: AdDetail) => ad.posts.some((p) => p.status === "publishing");

/** One ad: preview in every shape, its words, approval, download, publishing and its posts. */
export function AdWorkspace({ initial }: { initial: AdDetail }) {
  const router = useRouter();
  const toast = useToast();
  const [ad, setAd] = useState(initial);
  const [format, setFormat] = useState<CreativeFormat>("portrait");
  // Shapes being made right now, and why a shape could not be made; one entry per shape, so switching never mixes them up.
  const [loadingFormats, setLoadingFormats] = useState<ReadonlySet<CreativeFormat>>(new Set());
  const [formatErrors, setFormatErrors] = useState<Partial<Record<CreativeFormat, string>>>({});
  const [busy, setBusy] = useState<Action | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const requested = useRef(new Set<string>());
  // The version on screen, read by renders that finish later: a shape of older words must not replace the newer ad.
  const revision = useRef(initial.revision);
  useEffect(() => {
    revision.current = ad.revision;
  }, [ad.revision]);

  const renderFormat = useCallback(
    async (target: CreativeFormat, version: number) => {
      const key = `${version}:${target}`;
      if (requested.current.has(key)) return;
      requested.current.add(key);
      setLoadingFormats((set) => new Set(set).add(target));
      setFormatErrors((errors) => ({ ...errors, [target]: undefined }));
      try {
        const { variant } = await api<{ variant: { format: CreativeFormat; url: string; revision: number } }>(`/api/app/creatives/${ad.id}/variant?format=${target}`, { method: "POST" });
        if (variant.revision !== revision.current) return;
        setAd((current) => (current.revision === variant.revision ? { ...current, formats: current.formats.map((f) => (f.format === variant.format ? { ...f, url: variant.url } : f)) } : current));
      } catch (err) {
        if (version === revision.current) setFormatErrors((errors) => ({ ...errors, [target]: errorText(err) }));
      } finally {
        requested.current.delete(key);
        setLoadingFormats((set) => {
          const next = new Set(set);
          next.delete(target);
          return next;
        });
      }
    },
    [ad.id],
  );

  /** Shows a shape, making it first when it does not exist yet. */
  const show = useCallback(
    (target: CreativeFormat, current: AdDetail) => {
      setFormat(target);
      const entry = current.formats.find((f) => f.format === target);
      if (current.status === "ready" && entry && !entry.url) void renderFormat(target, current.revision);
    },
    [renderFormat],
  );

  const refresh = useCallback(
    (next: AdDetail) => {
      revision.current = next.revision;
      setAd(next);
      // A new version drops the other shapes; bring back the one on screen.
      if (next.status === "ready" && format !== "portrait") show(format, next);
    },
    [format, show],
  );

  usePoll<{ ad: AdDetail }>(`/api/app/creatives/${ad.id}`, {
    enabled: isWorking(ad) || hasMovingPost(ad),
    intervalMs: 1500,
    maxIntervalMs: 5000,
    onData: (data) => refresh(data.ad),
    done: (data) => !isWorking(data.ad) && !hasMovingPost(data.ad),
  });

  async function reload() {
    try {
      const data = await api<{ ad: AdDetail }>(`/api/app/creatives/${ad.id}`);
      refresh(data.ad);
    } catch (err) {
      toast.error(errorText(err));
    }
  }

  async function act(action: Action) {
    setBusy(action);
    try {
      const data = await api<{ ad: AdDetail }>(`/api/app/creatives/${ad.id}`, { method: "POST", body: { action } });
      refresh(data.ad);
      if (action === "archive") {
        toast.success("Ad archived.");
        router.push("/app/ads");
        return;
      }
      toast.success(
        {
          approve: "Approved.",
          unapprove: "Approval removed.",
          unarchive: "Ad restored to your gallery.",
          rerender: "Making this ad again.",
        }[action],
      );
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(null);
      setConfirmArchive(false);
    }
  }

  const working = isWorking(ad);
  const ready = ad.status === "ready" && !ad.archived;

  return (
    <div className="mx-auto max-w-6xl">
      <Link href={ad.archived ? "/app/ads?archived=1" : "/app/ads"} className="-ml-1 mb-3 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-sm font-semibold text-muted hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden="true" />
        {ad.archived ? "Archived ads" : "All ads"}
      </Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-muted">
            {ad.style}
            {ad.kind === "video" && !/video|reel/i.test(ad.style) ? " video" : ""}
            {ad.campaignName ? ` · ${ad.campaignName}` : ""}
          </p>
          <h1 className="mt-0.5 text-2xl font-extrabold tracking-tight text-ink sm:text-[28px]">{ad.headline || "Untitled ad"}</h1>
          <div className="mt-2 flex flex-wrap gap-1.5" aria-live="polite">
            <Badge tone={AD_STATUS[ad.status].tone}>{working && ad.updating ? "Updating" : AD_STATUS[ad.status].label}</Badge>
            {ad.approved ? (
              <Badge tone="ok">
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                Approved
              </Badge>
            ) : null}
            {ad.archived ? <Badge>Archived</Badge> : null}
          </div>
        </div>
        {ad.archived ? (
          <Button onClick={() => act("unarchive")} loading={busy === "unarchive"} icon={<ArchiveRestore className="size-4" aria-hidden="true" />}>
            Restore ad
          </Button>
        ) : (
          <Button size="lg" onClick={() => setPublishing(true)} disabled={!ready} icon={<Send className="size-4" aria-hidden="true" />} className="max-sm:w-full">
            Post this ad
          </Button>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:items-start">
        <div className="min-w-0 lg:sticky lg:top-6">
          <AdPreview ad={ad} format={format} onFormat={(f) => show(f, ad)} loading={loadingFormats.has(format)} error={formatErrors[format] ?? null} onRetryFormat={() => show(format, ad)} />
          {ad.status === "failed" ? (
            <Notice tone="danger" className="mt-3" title="This ad could not be made">
              <p>Try making it again. If it fails twice, archive it and make a new set.</p>
              <Button size="sm" variant="secondary" className="mt-2" onClick={() => act("rerender")} loading={busy === "rerender"} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
                Make it again
              </Button>
            </Notice>
          ) : null}
        </div>

        <div className="min-w-0 space-y-5">
          {!ad.archived ? (
            <Card>
              <CardBody className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="min-w-0 text-sm text-ink-2 sm:flex-1">
                  {ad.approved ? "You approved this ad. It is ready to post." : working ? "Have a look once it is ready." : "Happy with it? Approve it so you know it is checked."}
                </p>
                <div className="flex flex-wrap gap-2">
                  {ad.approved ? (
                    <Button variant="ghost" onClick={() => act("unapprove")} loading={busy === "unapprove"}>
                      Remove approval
                    </Button>
                  ) : (
                    <Button variant="secondary" onClick={() => act("approve")} loading={busy === "approve"} disabled={ad.status !== "ready"} icon={<CheckCircle2 className="size-4" aria-hidden="true" />}>
                      Approve
                    </Button>
                  )}
                  <Button variant="ghost" onClick={() => setConfirmArchive(true)} icon={<Archive className="size-4" aria-hidden="true" />}>
                    Archive
                  </Button>
                </div>
              </CardBody>
            </Card>
          ) : (
            <Notice tone="neutral">This ad is archived. Restore it to change its words or post it.</Notice>
          )}

          <PictureWordsCard key={`picture-${JSON.stringify([ad.text.headline, ad.text.subhead, ad.text.cta, ad.text.badge])}`} ad={ad} onSaved={refresh} disabled={ad.archived} />
          <PostTextCard key={`post-${ad.text.caption}-${ad.text.hashtags.join(" ")}`} ad={ad} onSaved={refresh} disabled={ad.archived} />

          <Card>
            <CardHeader title="Posts of this ad" description={ad.posts.length ? "Newest first, with how each platform took it." : undefined} />
            <CardBody className={ad.posts.length ? "space-y-5" : undefined}>
              {ad.posts.length ? (
                ad.posts.map((post) => (
                  <div key={post.id} className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-ink">{post.whenLabel}</p>
                      <PostStatusBadges post={post} />
                    </div>
                    <PlatformResults post={post} />
                    {post.error ? <p className="text-sm text-danger">{post.error}</p> : null}
                    <PostActions post={post} onChanged={reload} />
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted">Not posted yet. Use Post this ad to send it to your accounts now or at a time you choose.</p>
              )}
            </CardBody>
          </Card>
        </div>
      </div>

      <PublishDialog ad={ad} open={publishing} onClose={() => setPublishing(false)} onPosted={reload} />
      <Dialog
        open={confirmArchive}
        onClose={() => setConfirmArchive(false)}
        size="sm"
        title="Archive this ad?"
        description="It leaves your gallery. You can restore it from Archived ads."
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmArchive(false)} disabled={busy === "archive"}>
              Keep it
            </Button>
            <Button onClick={() => act("archive")} loading={busy === "archive"}>
              Archive
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          {ad.scheduled ? `It has ${ad.scheduled === 1 ? "a scheduled post" : `${ad.scheduled} scheduled posts`}. They still go out unless you cancel them below.` : "Posts already made stay where they are."}
        </p>
      </Dialog>
    </div>
  );
}
