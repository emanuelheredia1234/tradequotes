import "server-only";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { CREATIVE_FORMATS } from "@/lib/types";
import { env } from "../env";
import { beatSeconds, renderTrack } from "./audio";
import { startEncoder } from "./ffmpeg";
import { createScene, loadAssets } from "./scene";
import { videoTemplate } from "./templates";
import type { RenderInput } from "./types";

export const VIDEO_FPS = 30;

export interface RenderedVideo {
  data: Buffer;
  mime: "video/mp4";
  width: number;
  height: number;
  durationMs: number;
  /** JPEG of the most representative frame, for thumbnails and cover images. */
  poster: Buffer;
}

function videoScale(): number {
  const height = Number(env().VIDEO_HEIGHT ?? 1920);
  if (!Number.isFinite(height) || height < 640) return 1;
  return Math.min(1, height / 1920);
}

/** Renders a vertical video ad: frames are drawn on a canvas and streamed to ffmpeg with a generated soundtrack. */
export async function renderVideo(input: RenderInput, opts: { onProgress?: (pct: number) => void | Promise<void> } = {}): Promise<RenderedVideo> {
  const template = videoTemplate(input.spec.template);
  if (!template) throw new Error(`Unknown video template "${input.spec.template}"`);

  const scale = videoScale();
  const base = CREATIVE_FORMATS.story;
  // H.264 needs even dimensions.
  const width = Math.round((base.width * scale) / 2) * 2;
  const height = Math.round((base.height * scale) / 2) * 2;
  const assets = await loadAssets(input, { width, height }, { photoCount: template.photoCount, blur: template.needsBlur, qr: template.needsQr });
  const { canvas, scene } = createScene(input, "story", assets, width / base.width);
  const { ctx } = scene;

  const beat = beatSeconds(input.spec.music);
  const seconds = Math.min(60, Math.max(4, template.duration(scene, beat)));
  const frames = Math.round(seconds * VIDEO_FPS);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tq-video-"));
  const audioFile = path.join(dir, "audio.wav");
  const output = path.join(dir, "out.mp4");
  try {
    await fs.writeFile(audioFile, renderTrack(input.spec.music, seconds, input.spec.seed).wav);
    const encoder = startEncoder({ width: scene.W, height: scene.H, fps: VIDEO_FPS, audioFile, output, seconds });
    const drawFrame = (t: number) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      ctx.filter = "none";
      ctx.shadowColor = "transparent";
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, scene.W, scene.H);
      template.draw(scene, t, seconds, beat);
    };
    try {
      let lastReport = 0;
      for (let i = 0; i < frames; i++) {
        drawFrame(i / VIDEO_FPS);
        await encoder.write(canvas.data());
        if (opts.onProgress && i - lastReport >= VIDEO_FPS) {
          lastReport = i;
          await opts.onProgress(Math.round((i / frames) * 95));
        }
      }
      await encoder.finish();
    } catch (err) {
      encoder.abort();
      throw err;
    }

    // Poster: just before the end, when the closing card is fully on screen.
    drawFrame(Math.max(0, seconds - 1.2));
    const poster = await sharp(canvas.data(), { raw: { width: scene.W, height: scene.H, channels: 4 } })
      .flatten({ background: "#000000" })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer();
    const data = await fs.readFile(output);
    return { data, mime: "video/mp4", width: scene.W, height: scene.H, durationMs: Math.round(seconds * 1000), poster };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
