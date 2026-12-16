"use client";

import { Sparkles } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/field";
import { useApiForm } from "@/components/ui/use-api-form";
import { CAMPAIGN_LIMITS, type AdsOverview, type CampaignCard } from "@/lib/dto/ads";

const FIELDS = ["images", "videos", "serviceId"] as const;

const range = (min: number, max: number) => Array.from({ length: max - min + 1 }, (_, i) => min + i);

interface Props {
  open: boolean;
  onClose: () => void;
  overview: Pick<AdsOverview, "services" | "photoCount" | "videoAvailable">;
  onCreated: (campaign: CampaignCard) => void;
}

/** Asks how many ads to make and starts them. */
export function NewAdsDialog({ open, onClose, overview, onCreated }: Props) {
  const form = useApiForm<{ campaign: CampaignCard }>(FIELDS);
  const [images, setImages] = useState<number>(CAMPAIGN_LIMITS.images.default);
  const [videos, setVideos] = useState<number>(overview.videoAvailable ? CAMPAIGN_LIMITS.videos.default : 0);
  const [serviceId, setServiceId] = useState("");

  const sending = useRef(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (sending.current) return;
    sending.current = true;
    const result = await form.submit("/api/app/campaigns", { images, videos, serviceId: serviceId || null }).finally(() => {
      sending.current = false;
    });
    if (result) onCreated(result.campaign);
  }

  return (
    <Dialog
      open={open}
      onClose={form.pending ? () => undefined : onClose}
      title="Make new ads"
      description="Made from your photos, your brand and what your profile confirms. Nothing is posted until you choose to."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={form.pending}>
            Cancel
          </Button>
          <Button type="submit" form="new-ads" loading={form.pending} icon={<Sparkles className="size-4" aria-hidden="true" />}>
            Make {images + videos} ads
          </Button>
        </>
      }
    >
      <form id="new-ads" onSubmit={submit} className="space-y-4" noValidate>
        {overview.photoCount === 0 ? (
          <Notice tone="warn" title="No photos of your work yet">
            The ads will use your brand colours and words only. Ads with photos of finished jobs get far more attention.
          </Notice>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Image ads" htmlFor="new-ads-images" error={form.fieldError("images")} hint="Ready in seconds.">
            <Select id="new-ads-images" value={images} onChange={(e) => setImages(Number(e.target.value))} invalid={Boolean(form.fieldError("images"))}>
              {range(CAMPAIGN_LIMITS.images.min, CAMPAIGN_LIMITS.images.max).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Video ads"
            htmlFor="new-ads-videos"
            error={form.fieldError("videos")}
            hint={overview.videoAvailable ? "About a minute each, with music." : "Videos cannot be made on this server right now."}
          >
            <Select id="new-ads-videos" value={videos} onChange={(e) => setVideos(Number(e.target.value))} disabled={!overview.videoAvailable} invalid={Boolean(form.fieldError("videos"))}>
              {range(CAMPAIGN_LIMITS.videos.min, CAMPAIGN_LIMITS.videos.max).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {overview.services.length ? (
          <Field label="Name the set after a service" htmlFor="new-ads-service" optional error={form.fieldError("serviceId")} hint="Helps you find these ads later.">
            <Select id="new-ads-service" value={serviceId} onChange={(e) => setServiceId(e.target.value)} invalid={Boolean(form.fieldError("serviceId"))}>
              <option value="">No, use the month</option>
              {overview.services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {form.error ? <Notice tone="danger">{form.error}</Notice> : null}
      </form>
    </Dialog>
  );
}
