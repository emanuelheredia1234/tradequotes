"use client";

import { AlertTriangle, ImagePlus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import { cn } from "@/lib/cn";
import { contrast, isHexColor, normalizeHex, readableOn } from "@/lib/color";
import { LIMITS, type BrandSectionData } from "@/lib/dto/settings";
import type { BrandKit, FontPairId } from "@/lib/types";
import { BrandPreview } from "./brand-preview";
import { SaveBar } from "./save-bar";
import { useSectionForm } from "./use-section-form";

type Colors = BrandKit["colors"];

const PALETTES: { name: string; colors: Colors }[] = [
  { name: "Navy and copper", colors: { primary: "#1f3a4d", accent: "#e8703a", ink: "#0d1620", paper: "#f6f2ea" } },
  { name: "Forest and gold", colors: { primary: "#1f5d3a", accent: "#e0a526", ink: "#10201a", paper: "#f7f5ee" } },
  { name: "Charcoal and yellow", colors: { primary: "#262a30", accent: "#f2b705", ink: "#111317", paper: "#f5f4f0" } },
  { name: "Brick and sand", colors: { primary: "#8c2f1c", accent: "#e9b44c", ink: "#1f1411", paper: "#fbf6ee" } },
  { name: "Slate and teal", colors: { primary: "#2f4a6b", accent: "#2fa38f", ink: "#121a24", paper: "#f4f6f8" } },
  { name: "Red and navy", colors: { primary: "#b3261e", accent: "#1f2a44", ink: "#121212", paper: "#f7f7f5" } },
];

const COLOR_FIELDS: { key: keyof Colors; label: string; hint: string }[] = [
  { key: "primary", label: "Main colour", hint: "Buttons and big panels." },
  { key: "accent", label: "Accent", hint: "Highlights and small details." },
  { key: "ink", label: "Dark", hint: "Text and dark backgrounds." },
  { key: "paper", label: "Light", hint: "Light backgrounds." },
];

interface Props {
  initial: BrandSectionData;
  logo: { id: string; url: string } | null;
  fonts: { id: FontPairId; label: string; sample: string }[];
}

function ColorField({ id, label, hint, value, onChange, error }: { id: string; label: string; hint: string; value: string; onChange(hex: string): void; error: string | null }) {
  const [draft, setDraft] = useState(value);
  const [shown, setShown] = useState(value);
  // A palette or undo changes the colour from outside; the text box follows (adjusted while rendering, not in an effect).
  if (value !== shown) {
    setShown(value);
    setDraft(value);
  }
  const invalid = draft.trim() !== "" && !isHexColor(draft);

  return (
    <Field label={label} htmlFor={`${id}-hex`} hint={hint} error={error ?? (invalid ? "Enter a colour like #1f3a4d." : null)}>
      <div className="flex gap-2">
        <label className="relative size-12 shrink-0 cursor-pointer overflow-hidden rounded-(--radius-control) border border-line-strong shadow-sm focus-within:ring-4 focus-within:ring-(--brand)/25" style={{ background: value }}>
          <span className="sr-only">{`Pick the ${label.toLowerCase()}`}</span>
          <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0" />
        </label>
        <Input
          id={`${id}-hex`}
          value={draft}
          spellCheck={false}
          autoCapitalize="none"
          maxLength={9}
          className="font-mono uppercase"
          invalid={invalid || Boolean(error)}
          onChange={(e) => {
            // Pasted values arrive as "#1F3A4D", "1f3a4d" or "# 1f3a4d"; keep only the hex digits.
            const digits = e.target.value.replace(/[^0-9a-f]/gi, "").slice(0, 6);
            const next = digits ? `#${digits}` : "";
            setDraft(next);
            if (isHexColor(next) && next.length === 7) onChange(normalizeHex(next));
          }}
          onBlur={() => {
            if (isHexColor(draft)) onChange(normalizeHex(draft));
            else setDraft(value);
          }}
        />
      </div>
    </Field>
  );
}

function LogoCard({ logo }: { logo: Props["logo"] }) {
  const toast = useToast();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy("upload");
    setError(null);
    const body = new FormData();
    body.set("kind", "logo");
    body.set("file", file);
    try {
      await api("/api/app/assets", { body });
      toast.success("Logo saved");
      router.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!logo) return;
    setBusy("remove");
    setError(null);
    try {
      await api(`/api/app/assets/${logo.id}`, { method: "DELETE" });
      setConfirm(false);
      toast.success("Logo removed");
      router.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader title="Logo" description="Saved as soon as you choose it. A PNG or SVG with a transparent background looks best." />
      <CardBody className="space-y-4">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex h-20 w-36 shrink-0 items-center justify-center rounded-xl border border-dashed border-line-strong bg-[repeating-conic-gradient(#f0ede5_0%_25%,#fff_0%_50%)] bg-size-[16px_16px] p-2">
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logo.url} alt="Your logo" className="max-h-full max-w-full object-contain" />
            ) : (
              <span className="text-xs font-medium text-muted">No logo yet</span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/heic,image/heif" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={upload} />
            <Button variant="secondary" loading={busy === "upload"} disabled={busy !== null} onClick={() => input.current?.click()} icon={<ImagePlus className="size-[18px]" aria-hidden="true" />}>
              {logo ? "Replace logo" : "Upload logo"}
            </Button>
            {logo ? (
              <Button variant="ghost" disabled={busy !== null} onClick={() => setConfirm(true)} icon={<Trash2 className="size-[18px]" aria-hidden="true" />}>
                Remove
              </Button>
            ) : null}
          </div>
        </div>
        <p aria-live="polite" className="text-sm font-medium text-danger">
          {error}
        </p>
      </CardBody>
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        size="sm"
        title="Remove your logo?"
        description="Your ads and quote page show your business name instead. You can upload a logo again any time."
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(false)} disabled={busy === "remove"}>
              Keep it
            </Button>
            <Button variant="danger" onClick={remove} loading={busy === "remove"}>
              Remove logo
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">Ads that were already made keep the logo they have.</p>
      </Dialog>
    </Card>
  );
}

export function BrandForm({ initial, logo, fonts }: Props) {
  const form = useSectionForm("brand", initial);
  const toast = useToast();
  const v = form.value;
  // Uploads and removals refresh the page; the new logo id arrives here and redraws the preview.
  const logoVersion = logo?.id ?? "none";

  const onPrimary = readableOn(v.colors.primary);
  const primaryContrast = contrast(v.colors.primary, onPrimary);
  const textContrast = contrast(v.colors.ink, v.colors.paper);
  const activePalette = PALETTES.find((p) => JSON.stringify(p.colors) === JSON.stringify(v.colors))?.name;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await form.save()) toast.success("Brand saved. New ads use it from now on");
  }

  const setColor = (key: keyof Colors, hex: string) => form.update({ colors: { ...v.colors, [key]: hex } });

  return (
    <form onSubmit={onSubmit} noValidate className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)] lg:items-start">
      <div className="order-2 space-y-6 lg:order-1">
        <Card>
          <CardHeader title="Colours" description="Used in every ad and on your quote page." />
          <CardBody className="space-y-6">
            <div>
              <p className="mb-2.5 text-sm font-semibold text-ink">Ready-made palettes</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {PALETTES.map((palette) => {
                  const active = activePalette === palette.name;
                  return (
                    <button
                      key={palette.name}
                      type="button"
                      aria-pressed={active}
                      onClick={() => form.update({ colors: { ...palette.colors } })}
                      className={cn(
                        "flex min-h-11 items-center gap-2.5 rounded-(--radius-control) border px-2.5 py-2 text-left text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--brand)",
                        active ? "border-ink bg-sunken" : "border-line hover:border-line-strong hover:bg-sunken",
                      )}
                    >
                      <span className="flex shrink-0 overflow-hidden rounded-md border border-black/10" aria-hidden="true">
                        {(["primary", "accent", "ink", "paper"] as const).map((k) => (
                          <span key={k} className="h-6 w-3.5" style={{ background: palette.colors[k] }} />
                        ))}
                      </span>
                      <span className="leading-tight text-ink">{palette.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              {COLOR_FIELDS.map((f) => (
                <ColorField key={f.key} id={`color-${f.key}`} label={f.label} hint={f.hint} value={v.colors[f.key]} onChange={(hex) => setColor(f.key, hex)} error={form.fieldError(`colors.${f.key}`)} />
              ))}
            </div>
            {primaryContrast < 4.5 ? (
              <p role="status" className="flex items-start gap-2 rounded-(--radius-control) bg-warn-soft px-4 py-3 text-sm text-warn">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>Text on your main colour is hard to read, especially on a phone in sunlight. Try a darker or a lighter main colour.</span>
              </p>
            ) : null}
            {textContrast < 4.5 ? (
              <p role="status" className="flex items-start gap-2 rounded-(--radius-control) bg-warn-soft px-4 py-3 text-sm text-warn">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>Your dark and light colours are too close. Text on light backgrounds will be hard to read.</span>
              </p>
            ) : null}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Fonts" description="One pair for headlines and body text." />
          <CardBody>
            <fieldset>
              <legend className="sr-only">Font pair</legend>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {fonts.map((font) => {
                  const checked = v.fontPair === font.id;
                  return (
                    <label
                      key={font.id}
                      className={cn(
                        "relative flex cursor-pointer flex-col gap-2 rounded-(--radius-control) border p-3 transition-colors has-focus-visible:ring-4 has-focus-visible:ring-(--brand)/25",
                        checked ? "border-ink bg-sunken ring-1 ring-ink" : "border-line hover:border-line-strong",
                      )}
                    >
                      <input type="radio" name="fontPair" value={font.id} checked={checked} onChange={() => form.update({ fontPair: font.id })} className="sr-only" />
                      <span className="flex items-center justify-between gap-2 text-sm font-semibold text-ink">
                        {font.label}
                        <span className={cn("size-4 rounded-full border-2", checked ? "border-ink bg-ink shadow-[inset_0_0_0_2px_white]" : "border-line-strong")} aria-hidden="true" />
                      </span>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={font.sample} alt="" width={280} height={62} className="h-auto w-full max-w-[280px]" />
                    </label>
                  );
                })}
              </div>
            </fieldset>
          </CardBody>
        </Card>

        <LogoCard logo={logo} />

        <Card>
          <CardHeader title="Words" />
          <CardBody className="space-y-5">
            <Field label="Tagline" htmlFor="tagline" optional error={form.fieldError("tagline")} hint="A few words under your name in ads. Describe what you do; leave out promises you cannot keep.">
              <Input id="tagline" value={v.tagline} onChange={(e) => form.update({ tagline: e.target.value })} maxLength={LIMITS.tagline} invalid={Boolean(form.fieldError("tagline"))} />
            </Field>
            <Field label="Tone of voice" htmlFor="tone" error={form.fieldError("tone")} hint="How your captions and emails sound, in a few words. For example: friendly, straightforward, local.">
              <Input id="tone" value={v.tone} onChange={(e) => form.update({ tone: e.target.value })} maxLength={LIMITS.tone} invalid={Boolean(form.fieldError("tone"))} />
            </Field>
          </CardBody>
        </Card>
      </div>

      <aside className="order-1 lg:sticky lg:top-6 lg:order-2" aria-label="Ad preview">
        <div className="mx-auto max-w-[300px] lg:max-w-none">
          <BrandPreview colors={v.colors} fontPair={v.fontPair} tagline={v.tagline} logoVersion={logoVersion} />
        </div>
      </aside>

      <SaveBar dirty={form.dirty} pending={form.pending} error={form.error} onReset={form.reset} className="order-3 lg:col-span-2" />
    </form>
  );
}
