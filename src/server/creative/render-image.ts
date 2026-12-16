import "server-only";
import sharp from "sharp";
import { CREATIVE_FORMATS, type CreativeFormat } from "@/lib/types";
import { createScene, loadAssets } from "./scene";
import { imageTemplate } from "./templates";
import type { RenderInput } from "./types";

export interface RenderedImage {
  data: Buffer;
  mime: "image/jpeg";
  width: number;
  height: number;
}

/** Renders one still ad in one aspect ratio as a high-quality JPEG. */
export async function renderImage(input: RenderInput, format: CreativeFormat = "portrait"): Promise<RenderedImage> {
  const template = imageTemplate(input.spec.template);
  const size = CREATIVE_FORMATS[format];
  const assets = await loadAssets(input, size, { photoCount: template.photoCount, blur: template.needsBlur, qr: template.needsQr });
  const { canvas, scene } = createScene(input, format, assets);
  template.draw(scene);
  // Re-encode through mozjpeg: visibly cleaner text edges than the canvas encoder at the same size.
  const data = await sharp(canvas.data(), { raw: { width: scene.W, height: scene.H, channels: 4 } })
    .flatten({ background: "#000000" })
    .jpeg({ quality: 90, mozjpeg: true, chromaSubsampling: "4:4:4" })
    .toBuffer();
  return { data, mime: "image/jpeg", width: scene.W, height: scene.H };
}
