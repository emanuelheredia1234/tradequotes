"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { useApiForm } from "@/components/ui/use-api-form";
import { AD_TEXT_LIMITS, type AdDetail, type AdText } from "@/lib/dto/ads";

const PICTURE_FIELDS = ["headline", "subhead", "cta", "badge"] as const;
const POST_FIELDS = ["caption", "hashtags", ...Array.from({ length: AD_TEXT_LIMITS.hashtags + 3 }, (_, i) => `hashtags.${i}`)] as const;

function Count({ value, max }: { value: string; max: number }) {
  const over = value.length > max;
  return (
    <span className={over ? "font-semibold text-danger" : undefined}>
      {value.length} of {max} characters
    </span>
  );
}

/** "#kitchens remodel, #local" -> ["#kitchens", "remodel", "#local"]: the server cleans and checks each tag. */
function splitTags(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

interface Props {
  ad: AdDetail;
  onSaved: (ad: AdDetail) => void;
  disabled: boolean;
}

/** The words drawn on the picture. Saving them makes the ad again. */
export function PictureWordsCard({ ad, onSaved, disabled }: Props) {
  const toast = useToast();
  const form = useApiForm<{ ad: AdDetail }>(PICTURE_FIELDS);
  const [text, setText] = useState<Pick<AdText, (typeof PICTURE_FIELDS)[number]>>({ headline: ad.text.headline, subhead: ad.text.subhead, cta: ad.text.cta, badge: ad.text.badge });
  const dirty = PICTURE_FIELDS.some((k) => text[k] !== ad.text[k]);
  const set = (key: (typeof PICTURE_FIELDS)[number]) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText((t) => ({ ...t, [key]: event.target.value }));

  const saving = useRef(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    // Each save of the picture words queues a render: a second Enter or click before the first answer must not queue another.
    if (saving.current) return;
    saving.current = true;
    const result = await form.submit(`/api/app/creatives/${ad.id}`, text, { method: "PATCH" }).finally(() => {
      saving.current = false;
    });
    if (!result) return;
    onSaved(result.ad);
    toast.success(result.ad.status === "ready" ? "Saved." : "Saved. The ad is being made again with your words.");
  }

  return (
    <Card>
      <CardHeader title="Words on the ad" description="Saving makes the ad again with these words. It takes a few seconds, longer for videos." />
      <CardBody>
        <form onSubmit={save} className="space-y-4" noValidate>
          <Field
            label="Headline"
            htmlFor="ad-headline"
            error={form.fieldError("headline")}
            hint={
              <>
                Wrap a word in *stars* to colour it. <Count value={text.headline} max={AD_TEXT_LIMITS.headline} />
              </>
            }
          >
            <Input id="ad-headline" value={text.headline} onChange={set("headline")} maxLength={AD_TEXT_LIMITS.headline + 20} invalid={Boolean(form.fieldError("headline"))} disabled={disabled} />
          </Field>
          <Field label="Sub-headline" htmlFor="ad-subhead" optional error={form.fieldError("subhead")} hint={<Count value={text.subhead} max={AD_TEXT_LIMITS.subhead} />}>
            <Textarea id="ad-subhead" rows={2} value={text.subhead} onChange={set("subhead")} invalid={Boolean(form.fieldError("subhead"))} disabled={disabled} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Button text" htmlFor="ad-cta" error={form.fieldError("cta")} hint={<Count value={text.cta} max={AD_TEXT_LIMITS.cta} />}>
              <Input id="ad-cta" value={text.cta} onChange={set("cta")} invalid={Boolean(form.fieldError("cta"))} disabled={disabled} />
            </Field>
            <Field label="Label above the headline" htmlFor="ad-badge" optional error={form.fieldError("badge")} hint={<Count value={text.badge} max={AD_TEXT_LIMITS.badge} />}>
              <Input id="ad-badge" value={text.badge} onChange={set("badge")} invalid={Boolean(form.fieldError("badge"))} disabled={disabled} />
            </Field>
          </div>
          <p className="text-sm text-muted">Only claims your profile backs up are allowed, such as “free” only when you confirmed free estimates.</p>
          {form.error ? <Notice tone="danger">{form.error}</Notice> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant={dirty ? "primary" : "secondary"} loading={form.pending} disabled={!dirty || disabled}>
              Save and update the ad
            </Button>
            {dirty ? (
              <Button variant="ghost" onClick={() => setText({ headline: ad.text.headline, subhead: ad.text.subhead, cta: ad.text.cta, badge: ad.text.badge })} disabled={form.pending}>
                Undo changes
              </Button>
            ) : null}
          </div>
        </form>
      </CardBody>
    </Card>
  );
}

/** The text that goes with the ad when it is posted. */
export function PostTextCard({ ad, onSaved, disabled }: Props) {
  const toast = useToast();
  const form = useApiForm<{ ad: AdDetail }>(POST_FIELDS);
  const [caption, setCaption] = useState(ad.text.caption);
  const [tags, setTags] = useState(ad.text.hashtags.join(" "));
  const dirty = caption !== ad.text.caption || splitTags(tags).join(" ") !== ad.text.hashtags.join(" ");
  const tagError = form.fieldError("hashtags") ?? POST_FIELDS.filter((f) => f.startsWith("hashtags.")).map((f) => form.fieldError(f)).find(Boolean) ?? null;

  const saving = useRef(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving.current) return;
    saving.current = true;
    const result = await form.submit(`/api/app/creatives/${ad.id}`, { caption, hashtags: splitTags(tags) }, { method: "PATCH" }).finally(() => {
      saving.current = false;
    });
    if (!result) return;
    setTags(result.ad.text.hashtags.join(" "));
    setCaption(result.ad.text.caption);
    onSaved(result.ad);
    toast.success("Post text saved.");
  }

  return (
    <Card>
      <CardHeader title="Post text" description="Each platform gets its own version with the link placed where it works there. You see each one before posting." />
      <CardBody>
        <form onSubmit={save} className="space-y-4" noValidate>
          <Field label="Caption" htmlFor="ad-caption" error={form.fieldError("caption")} hint={<>Keep the point in the first sentence: most apps cut the rest. <Count value={caption} max={AD_TEXT_LIMITS.caption} /></>}>
            <Textarea id="ad-caption" rows={6} value={caption} onChange={(e) => setCaption(e.target.value)} invalid={Boolean(form.fieldError("caption"))} disabled={disabled} />
          </Field>
          <Field label="Hashtags" htmlFor="ad-hashtags" optional error={tagError} hint={`Separate with spaces. Up to ${AD_TEXT_LIMITS.hashtags}.`}>
            <Input id="ad-hashtags" value={tags} onChange={(e) => setTags(e.target.value)} invalid={Boolean(tagError)} disabled={disabled} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          </Field>
          {form.error ? <Notice tone="danger">{form.error}</Notice> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant={dirty ? "primary" : "secondary"} loading={form.pending} disabled={!dirty || disabled}>
              Save post text
            </Button>
            {dirty ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setCaption(ad.text.caption);
                  setTags(ad.text.hashtags.join(" "));
                }}
                disabled={form.pending}
              >
                Undo changes
              </Button>
            ) : null}
          </div>
        </form>
      </CardBody>
    </Card>
  );
}
