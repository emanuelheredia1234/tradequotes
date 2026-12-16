import "server-only";
import { createCanvas, loadImage, type Canvas } from "@napi-rs/canvas";
import QRCode from "qrcode";
import { CREATIVE_FORMATS, type CreativeFormat } from "@/lib/types";
import { ensureContrast, normalizeHex, readableOn } from "@/lib/color";
import { ensureFonts, fontPair } from "./fonts";
import { loadBlurred, loadLogo, loadPhoto, type Rect } from "./draw";
import { seeded } from "./anim";
import type { LoadedPhoto, Palette, RenderBrand, RenderInput, Scene } from "./types";

/**
 * Area that must contain all text, logos and buttons, per format.
 *
 * story (9:16) uses the box that is clear of interface chrome on Instagram
 * Reels and Stories, TikTok and YouTube Shorts at the same time: on a
 * 1080x1920 canvas that is x 120-888, y 288-1248. The bottom third of a
 * vertical video is covered by captions and buttons on every platform, so it
 * only ever carries background. In the lower part of the box TikTok's button
 * column also covers x > 780: see `storyLowerRight`.
 *
 * landscape (4:3) is used for Google Business Profile, which may crop to a
 * centred square, so content stays inside the middle 900x900 of 1200x900.
 */
export function safeArea(format: CreativeFormat, W: number, H: number): Rect {
  switch (format) {
    case "story":
      return { x: W * (120 / 1080), y: H * (288 / 1920), w: W * (768 / 1080), h: H * (960 / 1920) };
    case "portrait":
      return { x: W * 0.06, y: W * 0.06, w: W * 0.88, h: H - W * 0.12 };
    case "pin":
      return { x: W * 0.065, y: W * 0.065, w: W * 0.87, h: H - W * 0.13 };
    case "square":
      return { x: W * 0.058, y: W * 0.058, w: W * 0.884, h: H - W * 0.116 };
    case "landscape":
      return { x: (W - H) / 2 + H * 0.05, y: H * 0.06, w: H * 0.9, h: H * 0.88 };
    case "wide":
      return { x: H * 0.066, y: H * 0.066, w: W - H * 0.132, h: H * 0.868 };
  }
}

/**
 * On vertical video the lower-right of the safe box sits under TikTok's button
 * column. Elements placed below this y must not extend past this x.
 */
export function storyLowerRight(W: number, H: number): { belowY: number; maxX: number } {
  return { belowY: H * (840 / 1920), maxX: W * (780 / 1080) };
}

export function resolvePalette(colors: RenderBrand["colors"]): Palette {
  const primary = normalizeHex(colors.primary, "#1d4ed8");
  const accent = normalizeHex(colors.accent, "#f97316");
  const ink = normalizeHex(colors.ink, "#0b1220");
  const paper = normalizeHex(colors.paper, "#ffffff");
  return {
    primary,
    accent,
    ink,
    paper,
    onPrimary: readableOn(primary, "#ffffff", ink),
    onAccent: readableOn(accent, "#ffffff", ink),
    accentOnDark: ensureContrast(accent, "#14181f", 4.5),
    accentOnPaper: ensureContrast(accent, paper, 3.2),
    primaryOnPaper: ensureContrast(primary, paper, 4.5),
  };
}

export interface SceneAssets {
  photos: LoadedPhoto[];
  logo: Scene["logo"];
  qr: Scene["qr"];
}

/** Decodes photos, logo and QR code once; reused for every frame and format of a render. */
export async function loadAssets(
  input: RenderInput,
  size: { width: number; height: number },
  needs: { photoCount: number; blur?: boolean; qr?: boolean },
): Promise<SceneAssets> {
  ensureFonts();
  const photos: LoadedPhoto[] = [];
  for (const p of input.photos.slice(0, Math.max(0, needs.photoCount))) {
    try {
      photos.push({
        id: p.id,
        image: await loadPhoto(p.data, size.width, size.height),
        blurred: needs.blur ? await loadBlurred(p.data, size.width, size.height) : null,
        focus: p.focus ?? { x: 0.5, y: 0.5 },
      });
    } catch {
      // An undecodable photo is skipped; templates cope with fewer photos than planned.
    }
  }
  const logo = input.brand.logo ? await loadLogo(input.brand.logo) : null;
  let qr: Scene["qr"] = null;
  if (needs.qr) {
    const png = await QRCode.toBuffer(input.brand.quoteUrl, {
      type: "png",
      errorCorrectionLevel: "M",
      margin: 0,
      width: 640,
      color: { dark: "#0b1220ff", light: "#ffffffff" },
    });
    qr = await loadImage(png);
  }
  return { photos, logo, qr };
}

export function createScene(input: RenderInput, format: CreativeFormat, assets: SceneAssets, scale = 1): { canvas: Canvas; scene: Scene } {
  ensureFonts();
  const base = CREATIVE_FORMATS[format];
  const W = Math.round(base.width * scale);
  const H = Math.round(base.height * scale);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  const scene: Scene = {
    ctx,
    W,
    H,
    format,
    safe: safeArea(format, W, H),
    u: Math.min(W, H) / 100,
    spec: input.spec,
    brand: input.brand,
    palette: resolvePalette(input.brand.colors),
    fonts: fontPair(input.brand.fontPair),
    photos: assets.photos,
    logo: assets.logo,
    qr: assets.qr,
    random: seeded(input.spec.seed),
  };
  return { canvas, scene };
}
