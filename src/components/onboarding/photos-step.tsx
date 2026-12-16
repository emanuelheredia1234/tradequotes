"use client";

import { AlertCircle, Camera, ImagePlus, Loader2, RotateCcw, Sun, Users, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { LeaveGuard } from "@/components/settings/leave-guard";
import { Button, LinkButton } from "@/components/ui/button";
import { Badge, Card, CardBody, CardHeader } from "@/components/ui/card";
import { ProgressBar } from "@/components/ui/progress";
import { useToast } from "@/components/ui/toast";
import { usePoll } from "@/components/ui/use-poll";
import { api, errorText } from "@/lib/client/api";
import { cn } from "@/lib/cn";
import type { Tone } from "@/lib/labels";
import { StepFooter } from "./setup-frame";
import { RECOMMENDED_PHOTOS, type SetupPhoto, type SetupPhotos } from "./types";

interface Props {
  initial: SetupPhotos;
  back: string | null;
  next: string;
}

interface Upload {
  key: string;
  name: string;
  preview: string;
  file: File;
  pct: number;
  state: "waiting" | "uploading" | "failed";
  error: string | null;
  /** The file cannot work however often it is sent (too big, not a photo, HEIC): no "Retry". */
  final: boolean;
}

// Mirrors the upload route's limit, so an oversized file is refused before it is sent.
const MAX_BYTES = 20 * 1024 * 1024;
const PARALLEL = 3;
// HEIC is left out on purpose: given a list without it, iPhones convert the photos they send to JPEG, which the
// server can read. A HEIC file that arrives anyway (dragged in on a Mac) is refused before it is sent.
const ACCEPT = "image/jpeg,image/png,image/webp";
const HEIC = /\.(heic|heif)$/i;

const STAGES: Record<NonNullable<SetupPhoto["stage"]>, { label: string; tone: Tone }> = {
  after: { label: "Finished job", tone: "ok" },
  before: { label: "Before", tone: "info" },
  progress: { label: "In progress", tone: "info" },
  team: { label: "Team", tone: "neutral" },
  other: { label: "Other", tone: "neutral" },
};

interface UploadReply {
  asset: { id: string; url: string; thumbUrl: string };
}

/** Rejection of an upload the contractor removed before it finished. */
class Cancelled extends Error {}

/** One multipart POST with upload progress, which fetch cannot report. */
function send(file: File, onProgress: (pct: number) => void, xhr: XMLHttpRequest): Promise<UploadReply> {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    body.set("kind", "work_photo");
    body.set("file", file);
    xhr.open("POST", "/api/app/assets");
    xhr.responseType = "json";
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress((event.loaded / event.total) * 100);
    };
    xhr.onload = () => {
      const data = xhr.response as (UploadReply & { error?: { message?: string } }) | null;
      if (xhr.status >= 200 && xhr.status < 300 && data?.asset) resolve(data);
      else reject(new Error(data?.error?.message ?? (xhr.status === 429 ? "Too many uploads at once. Wait a minute and try again." : "The upload did not work. Try again.")));
    };
    xhr.onerror = () => reject(new Error("Could not reach the server. Check your connection and try again."));
    xhr.onabort = () => reject(new Cancelled());
    xhr.send(body);
  });
}

let uploadCounter = 0;

export function PhotosStep({ initial, back, next }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [photos, setPhotos] = useState<SetupPhoto[]>(initial.photos);
  const [analyzing, setAnalyzing] = useState(initial.analyzing);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState(false);
  const [announce, setAnnounce] = useState("");
  const active = useRef(0);

  const uploading = uploads.some((u) => u.state !== "failed");
  const unsorted = photos.some((p) => p.stage === null);

  usePoll<SetupPhotos>("/api/app/onboarding/photos", {
    // Keep reading while the background check has photos left to look at.
    enabled: !uploading && (analyzing || unsorted),
    intervalMs: 2500,
    done: (data) => !data.analyzing,
    onData: (data) => {
      setPhotos(data.photos);
      setAnalyzing(data.analyzing);
    },
  });

  const update = (key: string, patch: Partial<Upload>) => setUploads((all) => all.map((u) => (u.key === key ? { ...u, ...patch } : u)));

  // Starts waiting uploads while fewer than PARALLEL are running. Network calls live here, not in a state
  // updater, because React may call an updater twice.
  const started = useRef(new Map<string, XMLHttpRequest>());
  // Uploads removed after their last byte was sent: the server may already be saving them, so they are deleted
  // as soon as they arrive instead of turning up again on the next refresh.
  const discarded = useRef(new Set<string>());
  const [slotFreed, setSlotFreed] = useState(0);
  useEffect(() => {
    const free = PARALLEL - active.current;
    const waiting = uploads.filter((u) => u.state === "waiting" && !started.current.has(u.key)).slice(0, Math.max(0, free));
    for (const item of waiting) {
      const xhr = new XMLHttpRequest();
      started.current.set(item.key, xhr);
      active.current += 1;
      update(item.key, { state: "uploading", pct: 2 });
      send(item.file, (pct) => update(item.key, { pct }), xhr)
        .then((reply) => {
          URL.revokeObjectURL(item.preview);
          setUploads((list) => list.filter((u) => u.key !== item.key));
          if (discarded.current.delete(item.key)) {
            void api(`/api/app/assets/${reply.asset.id}`, { method: "DELETE" }).catch(() => toast.error("A photo you removed was added after all. Remove it from the list."));
            return;
          }
          setPhotos((list) => (list.some((p) => p.id === reply.asset.id) ? list : [{ id: reply.asset.id, url: reply.asset.url, thumbUrl: reply.asset.thumbUrl, stage: null, caption: "", hasPeople: false }, ...list]));
          setAnalyzing(true);
        })
        .catch((err: unknown) => {
          discarded.current.delete(item.key);
          if (err instanceof Cancelled) return;
          update(item.key, { state: "failed", error: err instanceof Error ? err.message : "The upload did not work. Try again." });
        })
        .finally(() => {
          active.current -= 1;
          started.current.delete(item.key);
          setSlotFreed((n) => n + 1);
        });
    }
  }, [uploads, slotFreed, toast]);

  // Announce when a batch is finished, so screen reader users know without watching the grid.
  const wasUploading = useRef(false);
  useEffect(() => {
    if (wasUploading.current && !uploading) {
      const failed = uploads.filter((u) => u.state === "failed").length;
      setAnnounce(failed ? `Upload finished. ${failed} could not be added.` : "All photos are uploaded.");
      router.refresh();
    }
    wasUploading.current = uploading;
  }, [uploading, uploads, router]);

  function add(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    const items: Upload[] = list.map((file) => {
      uploadCounter += 1;
      const heic = HEIC.test(file.name) || /^image\/hei[cf]/.test(file.type);
      const notImage = !heic && !file.type.startsWith("image/");
      const tooBig = file.size > MAX_BYTES;
      const error = heic
        ? "HEIC photos cannot be used. Save it as a JPG and add it again."
        : notImage
          ? "This is not a photo. Choose a JPG, PNG or WebP file."
          : tooBig
            ? "This photo is over 20 MB. Choose a smaller copy."
            : null;
      return {
        key: `u${uploadCounter}`,
        name: file.name,
        // Browsers cannot draw HEIC, so it gets the plain placeholder rather than a broken image.
        preview: heic || notImage ? "" : URL.createObjectURL(file),
        file,
        pct: 0,
        state: error ? "failed" : "waiting",
        error,
        final: error !== null,
      };
    });
    setUploads((all) => [...items, ...all]);
    setAnnounce(`Uploading ${list.length} ${list.length === 1 ? "photo" : "photos"}.`);
  }

  function retry(key: string) {
    update(key, { state: "waiting", error: null, pct: 0 });
  }

  /** Takes a file off the list, stopping its upload if one is under way. */
  function dismiss(upload: Upload) {
    const xhr = started.current.get(upload.key);
    if (xhr) {
      // Every byte sent: the server may be saving it already, and aborting now would not stop that.
      if (upload.pct >= 100) discarded.current.add(upload.key);
      else xhr.abort();
    }
    if (upload.preview) URL.revokeObjectURL(upload.preview);
    setUploads((all) => all.filter((u) => u.key !== upload.key));
    setAnnounce(`${upload.name} removed.`);
  }

  async function remove(photo: SetupPhoto) {
    setRemoving((s) => new Set(s).add(photo.id));
    try {
      await api(`/api/app/assets/${photo.id}`, { method: "DELETE" });
      setPhotos((list) => list.filter((p) => p.id !== photo.id));
      toast.success("Photo removed");
      router.refresh();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setRemoving((s) => {
        const n = new Set(s);
        n.delete(photo.id);
        return n;
      });
    }
  }

  function onDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    add(event.dataTransfer.files);
  }

  const count = photos.length;
  const pct = Math.min(100, (count / RECOMMENDED_PHOTOS) * 100);
  const sending = uploads.filter((u) => u.state !== "failed").length;

  return (
    <div className="space-y-6">
      {/* Leaving the page stops the uploads still under way; the contractor is asked first. */}
      <LeaveGuard dirty={uploading} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_260px] lg:items-start">
        <div className="space-y-4">
          <label
            htmlFor="photo-files"
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center rounded-(--radius-card) border-2 border-dashed px-6 py-8 text-center transition-colors has-focus-visible:ring-4 has-focus-visible:ring-(--brand)/25",
              dragging ? "border-(--brand) bg-brand-soft" : "border-line-strong bg-surface hover:border-ink/40 hover:bg-sunken",
            )}
          >
            <span className="flex size-12 items-center justify-center rounded-2xl bg-sunken text-ink-2">
              <ImagePlus className="size-6" aria-hidden="true" />
            </span>
            <span className="mt-3 text-base font-bold text-ink">Choose photos</span>
            <span className="mt-1 text-sm text-muted">
              <span className="hidden sm:inline">or drop them here. </span>Pick as many as you like at once.
            </span>
            <input
              id="photo-files"
              type="file"
              multiple
              accept={ACCEPT}
              className="sr-only"
              onChange={(e) => {
                if (e.target.files) add(e.target.files);
                e.target.value = "";
              }}
            />
          </label>

          <div className="rounded-(--radius-card) border border-line bg-surface p-4 shadow-card">
            <div className="flex items-center justify-between gap-3 text-sm">
              <p className="font-semibold text-ink">
                {count === 0 ? (sending ? "No photos added yet" : "No photos yet") : `${count} ${count === 1 ? "photo" : "photos"} added`}
                <span className="font-normal text-muted"> · {sending ? `${sending} still uploading` : `${RECOMMENDED_PHOTOS} or more works best`}</span>
              </p>
              {analyzing || unsorted ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Sorting photos
                </span>
              ) : null}
            </div>
            <ProgressBar value={pct} label="Photos added toward five" className="mt-2" />
          </div>

          <p className="sr-only" aria-live="polite">
            {announce}
          </p>

          {uploads.length || photos.length ? (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {/* Problems first, so they are seen without scrolling past the uploads still under way. */}
              {[...uploads.filter((u) => u.state === "failed"), ...uploads.filter((u) => u.state !== "failed")].map((u) =>
                u.state === "failed" ? (
                  // Laid out in the flow rather than over a fixed-size picture, so a long message makes the tile taller instead of being cut off.
                  <li key={u.key} className="relative flex min-h-32 flex-col justify-end overflow-hidden rounded-xl border border-line bg-ink p-2.5 text-white">
                    {u.preview ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={u.preview} alt="" className="absolute inset-0 size-full object-cover opacity-30" />
                    ) : null}
                    <p className="relative flex items-start gap-1.5 text-xs font-medium leading-snug">
                      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 break-words">
                        <span className="block font-semibold">{u.name}</span>
                        {u.error}
                      </span>
                    </p>
                    <div className="relative mt-2 flex flex-wrap gap-1.5">
                      {u.final ? null : (
                        <Button size="sm" variant="secondary" className="h-11 flex-1 px-2" onClick={() => retry(u.key)} icon={<RotateCcw className="size-3.5" aria-hidden="true" />}>
                          Retry
                        </Button>
                      )}
                      <Button size="sm" variant="secondary" className="h-11 flex-1 px-2" onClick={() => dismiss(u)} aria-label={`Dismiss ${u.name}`}>
                        Dismiss
                      </Button>
                    </div>
                  </li>
                ) : (
                  <li key={u.key} className="relative overflow-hidden rounded-xl border border-line bg-sunken">
                    <div className="aspect-[4/3]">
                      {u.preview ? (
                        // A local preview of the file being sent; next/image cannot read blob URLs.
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={u.preview} alt="" className="size-full object-cover opacity-60" />
                      ) : (
                        <div className="flex size-full items-center justify-center text-muted">
                          <Camera className="size-6" aria-hidden="true" />
                        </div>
                      )}
                    </div>
                    <div className="absolute inset-x-2.5 bottom-2.5">
                      <p className="mb-1 inline-block rounded-md bg-ink/75 px-1.5 py-0.5 text-xs font-semibold text-white">{u.state === "waiting" ? "Waiting" : `Uploading ${Math.round(u.pct)}%`}</p>
                      <ProgressBar value={u.state === "waiting" ? 0 : u.pct} label={`Uploading ${u.name}`} className="bg-white/70" />
                    </div>
                    <button
                      type="button"
                      onClick={() => dismiss(u)}
                      aria-label={`Stop uploading ${u.name}`}
                      className="absolute right-1 top-1 flex size-11 items-center justify-center rounded-full text-white"
                    >
                      <span className="flex size-8 items-center justify-center rounded-full bg-ink/70 shadow-sm transition-colors hover:bg-ink">
                        <X className="size-4" aria-hidden="true" />
                      </span>
                    </button>
                  </li>
                ),
              )}
              {photos.map((photo) => {
                const stage = photo.stage ? STAGES[photo.stage] : null;
                return (
                  <li key={photo.id} className="group relative overflow-hidden rounded-xl border border-line bg-sunken">
                    <div className="aspect-[4/3]">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={photo.thumbUrl} alt={photo.caption || "Photo of your work"} className="size-full object-cover" loading="lazy" />
                    </div>
                    <div className="absolute left-2 top-2 flex flex-wrap gap-1">
                      {stage ? (
                        <Badge tone={stage.tone} className="shadow-sm">
                          {stage.label}
                        </Badge>
                      ) : (
                        <Badge className="bg-surface/90 shadow-sm">{analyzing ? "Sorting…" : "Not sorted"}</Badge>
                      )}
                      {photo.hasPeople ? (
                        <Badge tone="warn" className="shadow-sm">
                          <Users className="size-3" aria-hidden="true" />
                          People
                        </Badge>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => remove(photo)}
                      disabled={removing.has(photo.id)}
                      aria-label={`Remove photo${photo.caption ? `: ${photo.caption}` : ""}`}
                      className="absolute right-1 top-1 flex size-11 items-center justify-center rounded-full text-white disabled:opacity-60"
                    >
                      <span className="flex size-8 items-center justify-center rounded-full bg-ink/70 shadow-sm transition-colors hover:bg-ink">
                        {removing.has(photo.id) ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <X className="size-4" aria-hidden="true" />}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>

        <Card>
          <CardHeader title="What makes a good ad photo" />
          <CardBody className="space-y-3 text-sm leading-relaxed text-ink-2">
            <p className="flex gap-2.5">
              <Camera className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
              <span>
                <strong className="text-ink">Finished work</strong>, close enough to see the craft. A before and an after from the same spot make the strongest ads.
              </span>
            </p>
            <p className="flex gap-2.5">
              <Sun className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
              <span>
                <strong className="text-ink">Daylight</strong>, phone held steady, no flash.
              </span>
            </p>
            <p className="flex gap-2.5">
              <Users className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
              <span>
                <strong className="text-ink">No customers&apos; faces</strong>, house numbers or licence plates. A photo of you or your crew at work is welcome.
              </span>
            </p>
          </CardBody>
        </Card>
      </div>

      <StepFooter back={back} skip={count === 0 ? next : null}>
        {count === 0 ? (
          <Button size="lg" disabled className="w-full sm:w-auto">
            Continue
          </Button>
        ) : (
          <LinkButton href={next} size="lg" className={cn("w-full sm:w-auto", uploading && "pointer-events-none opacity-55")} aria-disabled={uploading || undefined}>
            {uploading ? "Uploading…" : "Continue"}
          </LinkButton>
        )}
      </StepFooter>
      {count > 0 && count < RECOMMENDED_PHOTOS ? (
        <p className="mt-3 text-center text-sm text-muted sm:-mt-4 sm:text-right">One photo is enough to start. More photos give your ads more variety.</p>
      ) : null}
    </div>
  );
}
