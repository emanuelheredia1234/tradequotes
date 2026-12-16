import "server-only";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { env } from "../env";

let resolved: string | null | undefined;

/** Path of a working ffmpeg binary, or null when none is installed. */
export function ffmpegPath(): string | null {
  if (resolved !== undefined) return resolved;
  // Order: explicit path, system binary, then the optional bundled static build.
  let bundled: string | null = null;
  try {
    bundled = createRequire(import.meta.url)("ffmpeg-static") as string | null;
  } catch {
    bundled = null;
  }
  const candidates = [env().FFMPEG_PATH, "ffmpeg", bundled].filter((c): c is string => Boolean(c));
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["-version"], { stdio: "ignore", timeout: 10_000 });
    if (probe.status === 0) return (resolved = candidate);
  }
  return (resolved = null);
}

export function hasFfmpeg(): boolean {
  return ffmpegPath() !== null;
}

export interface Encoder {
  /** Queues one RGBA frame, waiting when ffmpeg is busy so memory stays flat. */
  write(frame: Buffer): Promise<void>;
  /** Closes the input and resolves when the file is fully written. */
  finish(): Promise<void>;
  abort(): void;
}

/**
 * Starts an H.264/AAC MP4 encode fed with raw RGBA frames on stdin.
 * Settings follow what Instagram, TikTok, YouTube and Facebook recommend for
 * uploads: yuv420p, high profile, 30 fps, AAC stereo, fast-start.
 */
export function startEncoder(opts: { width: number; height: number; fps: number; audioFile: string; output: string; seconds: number }): Encoder {
  const bin = ffmpegPath();
  if (!bin) throw new Error("ffmpeg is not installed, so video ads cannot be rendered. On Replit add the ffmpeg system dependency.");
  const args = [
    "-y",
    "-loglevel", "error",
    "-f", "rawvideo",
    "-pix_fmt", "rgba",
    "-s", `${opts.width}x${opts.height}`,
    "-r", String(opts.fps),
    "-i", "pipe:0",
    "-i", opts.audioFile,
    "-map", "0:v:0",
    "-map", "1:a:0",
    // Convert full-range RGB to broadcast-range BT.709 so brand colours stay accurate.
    "-vf", "scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p",
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "19",
    "-profile:v", "high",
    "-level", "4.2",
    "-g", String(opts.fps * 2),
    "-color_primaries", "bt709",
    "-color_trc", "bt709",
    "-colorspace", "bt709",
    "-color_range", "tv",
    "-c:a", "aac",
    "-b:a", "160k",
    "-ar", "44100",
    "-t", opts.seconds.toFixed(3),
    "-movflags", "+faststart",
    opts.output,
  ];
  const child = spawn(bin, args, { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => {
    if (stderr.length < 4000) stderr += d.toString();
  });
  let failure: Error | null = null;
  child.on("error", (err) => (failure = err));
  child.stdin.on("error", (err) => (failure ??= err));
  const closed = once(child, "close") as Promise<[number | null]>;

  return {
    async write(frame) {
      if (failure) throw failure;
      if (!child.stdin.write(frame)) await once(child.stdin, "drain");
    },
    async finish() {
      child.stdin.end();
      const [code] = await closed;
      if (code !== 0) throw new Error(`ffmpeg failed (exit ${code}): ${stderr.trim().slice(0, 600) || failure?.message || "unknown error"}`);
    },
    abort() {
      child.kill("SIGKILL");
    },
  };
}
