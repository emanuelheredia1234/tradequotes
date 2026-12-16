"use client";

import { AlertCircle, ImagePlus, RotateCw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { ProgressBar } from "@/components/ui/progress";

export interface UploadedPhoto {
  id: string;
  thumbUrl: string;
}

export interface PhotoItem {
  key: string;
  status: "uploading" | "done" | "error";
  /** 0 to 100 while uploading. */
  progress: number;
  /** Local preview while uploading, then the server's thumbnail. */
  preview: string | null;
  id?: string;
  error?: string;
}

/** Sends one prepared file; reports progress and resolves with the stored photo. */
export type PhotoUploader = (file: File, onProgress: (percent: number) => void) => Promise<UploadedPhoto>;

const MAX_BYTES = 12 * 1024 * 1024;
const LONG_SIDE = 1600;
const PHOTO_NAME = /\.(jpe?g|png|webp|heic|heif|gif|avif)$/i;

function looksLikePhoto(file: File): boolean {
  // Some in-app browsers hand over files without a type, so the extension counts too.
  return file.type.startsWith("image/") || (!file.type && PHOTO_NAME.test(file.name));
}

/**
 * Phone photos are often 4 to 12 MB; in an in-app browser on mobile data that
 * is a long wait. Large pictures are scaled to 1600 px on the long side before
 * they leave the phone. Anything the browser cannot decode (HEIC on most
 * Android browsers) is sent as it is and converted by the server.
 */
async function prepare(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/gif" || typeof createImageBitmap !== "function") return file;
  try {
    const bitmap = await createImageBitmap(file, {
      imageOrientation: "from-image",
    });
    const scale = Math.min(1, LONG_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 2_500_000) {
      bitmap.close();
      return file;
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", {
      type: "image/jpeg",
    });
  } catch {
    return file;
  }
}

/** A failed upload. `status` is 0 when the request never got an answer. */
export class UploadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Only a lost connection, a busy server or a rate limit can go better on a second try; a refused file cannot. */
function worthRetrying(err: unknown): boolean {
  return !(err instanceof UploadError) || err.status === 0 || err.status === 429 || err.status >= 500;
}

/**
 * Multipart POST with upload progress (fetch cannot report it). Rejects with
 * a message that is safe to show.
 */
export function uploadWithProgress(url: string, form: FormData, onProgress: (percent: number) => void): Promise<UploadedPhoto> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.responseType = "text";
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
    };
    xhr.onerror = () => reject(new UploadError("The upload did not go through. Check your connection and try again.", 0));
    xhr.ontimeout = xhr.onerror;
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data && typeof data === "object" && "id" in data && "thumbUrl" in data) {
        onProgress(100);
        resolve(data as UploadedPhoto);
        return;
      }
      const message = (data as { error?: { message?: string } } | null)?.error?.message;
      reject(new UploadError(xhr.status === 429 ? "Too many uploads at once. Wait a minute and try again." : (message ?? "That photo could not be uploaded. Try another one."), xhr.status));
    };
    xhr.timeout = 120_000;
    xhr.send(form);
  });
}

let sequence = 0;

/**
 * State of a set of photo uploads. Each picked file starts uploading at once
 * and independently, so one slow or failed photo never blocks the others or
 * the rest of the form.
 */
export function usePhotoUploads(opts: { max: number; initial?: UploadedPhoto[]; upload: PhotoUploader; onUploaded?: () => void }) {
  const [items, setItems] = useState<PhotoItem[]>(() =>
    (opts.initial ?? []).map((p) => ({
      key: `saved-${p.id}`,
      status: "done",
      progress: 100,
      preview: p.thumbUrl,
      id: p.id,
    })),
  );
  // Removing a photo only takes it off this request; the server already holds every photo it received and
  // counts them against the limit, so those still use up room.
  const [removedSent, setRemovedSent] = useState(0);
  const capacity = Math.max(0, opts.max - removedSent);
  const files = useRef(new Map<string, File>());
  const objectUrls = useRef(new Set<string>());
  const latest = useRef(opts);
  useEffect(() => {
    latest.current = opts;
  });

  useEffect(() => {
    const urls = objectUrls.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const patch = useCallback((key: string, change: Partial<PhotoItem>) => {
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...change } : item)));
  }, []);

  const start = useCallback(
    async (key: string, original: File) => {
      patch(key, { status: "uploading", progress: 0, error: undefined });
      const file = await prepare(original);
      if (file.size > MAX_BYTES) {
        files.current.delete(key);
        patch(key, {
          status: "error",
          error: "This photo is larger than 12 MB. Choose a smaller one.",
        });
        return;
      }
      try {
        const photo = await latest.current.upload(file, (progress) => patch(key, { progress }));
        files.current.delete(key);
        patch(key, {
          status: "done",
          progress: 100,
          id: photo.id,
          preview: photo.thumbUrl,
        });
        latest.current.onUploaded?.();
      } catch (err) {
        if (!worthRetrying(err)) files.current.delete(key);
        patch(key, {
          status: "error",
          error: err instanceof Error ? err.message : "That photo could not be uploaded.",
        });
      }
    },
    [patch],
  );

  const add = useCallback(
    (picked: FileList | File[]) => {
      const room = capacity - items.length;
      const chosen = Array.from(picked).slice(0, Math.max(0, room));
      const fresh: PhotoItem[] = chosen.map((file) => {
        sequence += 1;
        const key = `new-${sequence}`;
        if (!looksLikePhoto(file))
          return {
            key,
            status: "error",
            progress: 0,
            preview: null,
            error: `"${file.name}" is not a photo. Choose a JPG, PNG or HEIC picture.`,
          };
        const preview = URL.createObjectURL(file);
        objectUrls.current.add(preview);
        files.current.set(key, file);
        return { key, status: "uploading", progress: 0, preview };
      });
      setItems((list) => [...list, ...fresh]);
      for (const item of fresh) {
        const file = files.current.get(item.key);
        if (file) void start(item.key, file);
      }
      return Array.from(picked).length - chosen.length;
    },
    [capacity, items.length, start],
  );

  const remove = useCallback(
    (key: string) => {
      const item = items.find((i) => i.key === key);
      if (item && item.status !== "error") setRemovedSent((n) => n + 1);
      files.current.delete(key);
      setItems((list) => list.filter((i) => i.key !== key));
    },
    [items],
  );

  const retry = useCallback(
    (key: string) => {
      const file = files.current.get(key);
      if (file) void start(key, file);
    },
    [start],
  );

  return {
    items,
    /** How many photos this picker can still hold in total, after removed photos that reached the server. */
    capacity,
    removedSent,
    add,
    remove,
    retry,
    canRetry: (key: string) => files.current.has(key),
    uploaded: items.filter((i) => i.status === "done" && i.id).map((i) => ({ id: i.id as string, thumbUrl: i.preview ?? "" })),
    pending: items.some((i) => i.status === "uploading"),
  };
}

export type PhotoUploads = ReturnType<typeof usePhotoUploads>;

/** Photo grid with an add button, per-photo progress, retry and remove. */
export function PhotoPicker({
  uploads,
  max,
  inputId,
  addLabel = "Add photos",
  afterRemovedHint,
}: {
  uploads: PhotoUploads;
  max: number;
  inputId: string;
  addLabel?: string;
  /** Where else photos can go once removed ones have used up the room. */
  afterRemovedHint?: string;
}) {
  const [overflow, setOverflow] = useState(0);
  const { items } = uploads;
  const done = items.filter((i) => i.status === "done").length;
  const busy = items.filter((i) => i.status === "uploading").length;
  const failed = items.filter((i) => i.status === "error").length;
  const full = items.length >= uploads.capacity;

  return (
    <div>
      {items.length ? (
        <ul className="mb-3 grid grid-cols-4 gap-2.5 sm:grid-cols-5">
          {items.map((item, index) => (
            <li key={item.key} className="relative">
              <div className={cn("relative aspect-square overflow-hidden rounded-xl border bg-sunken", item.status === "error" ? "border-danger" : "border-line")}>
                {/* A refused file may not even decode, so failed items show the warning sign instead of a broken picture. */}
                {item.preview && item.status !== "error" ? (
                  // eslint-disable-next-line @next/next/no-img-element -- local blob or inline data preview; nothing to optimise.
                  <img src={item.preview} alt={`Photo ${index + 1}`} className={cn("size-full object-cover", item.status === "uploading" && "opacity-60")} />
                ) : (
                  <span className="flex size-full items-center justify-center text-danger">
                    <AlertCircle className="size-6" aria-hidden="true" />
                  </span>
                )}
                {item.status === "uploading" ? (
                  <div className="absolute inset-x-1.5 bottom-1.5">
                    <ProgressBar value={item.progress} label={`Uploading photo ${index + 1}`} className="h-1.5 bg-white/70" />
                  </div>
                ) : null}
                {item.status === "error" && uploads.canRetry(item.key) ? (
                  <button
                    type="button"
                    onClick={() => uploads.retry(item.key)}
                    className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-white/75 text-xs font-semibold text-danger"
                    aria-label={`Try photo ${index + 1} again`}
                  >
                    <RotateCw className="size-5" aria-hidden="true" />
                    Retry
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => uploads.remove(item.key)}
                aria-label={`Remove photo ${index + 1}`}
                className="absolute -right-3 -top-3 flex size-11 items-center justify-center rounded-full"
              >
                <span className="flex size-7 items-center justify-center rounded-full bg-ink text-white shadow-sm ring-2 ring-white">
                  <X className="size-4" aria-hidden="true" />
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {items
        .filter((i) => i.status === "error" && i.error)
        .map((i) => (
          <p key={i.key} className="mb-2 flex items-start gap-1.5 text-sm font-medium text-danger">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {i.error}
          </p>
        ))}

      {full ? (
        <p className="text-sm text-muted">
          {uploads.removedSent
            ? `This request can take ${max} photos, and removed photos still count.${afterRemovedHint ? ` ${afterRemovedHint}` : ""}`
            : `That is the most photos one request can have (${max}).`}
        </p>
      ) : (
        <>
          <input
            id={inputId}
            type="file"
            accept="image/*"
            multiple
            className="peer sr-only"
            onChange={(event) => {
              const picked = event.currentTarget.files;
              if (picked?.length) setOverflow(uploads.add(picked));
              // Clearing lets the same photo be picked again after removing it.
              event.currentTarget.value = "";
            }}
          />
          <label
            htmlFor={inputId}
            className="flex min-h-14 cursor-pointer items-center justify-center gap-2 rounded-(--radius-control) border-2 border-dashed border-line-strong bg-surface px-4 text-[15px] font-semibold text-ink transition-colors hover:border-(--brand-ink) hover:bg-(--brand-soft) peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-(--brand)"
          >
            <ImagePlus className="size-5 text-(--brand-ink)" aria-hidden="true" />
            {items.length ? "Add more photos" : addLabel}
          </label>
        </>
      )}
      {overflow > 0 ? (
        <p className="mt-2 text-sm text-muted">
          {overflow === 1 ? "One photo was" : `${overflow} photos were`} left out: one request can take {max}.
        </p>
      ) : null}

      <p className="sr-only" aria-live="polite">
        {items.length ? `${done} of ${items.length} photos uploaded${busy ? `, ${busy} uploading` : ""}${failed ? `, ${failed} not uploaded` : ""}.` : ""}
      </p>
    </div>
  );
}
