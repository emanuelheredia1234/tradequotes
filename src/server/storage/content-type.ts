const TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  wav: "audio/wav",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  ics: "text/calendar; charset=utf-8",
  json: "application/json",
};

/** Storage keys always end in a known extension, so the content type follows from the key. */
export function contentTypeForKey(key: string): string {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  return TYPES[ext] ?? "application/octet-stream";
}

export function extensionForMime(mime: string): string {
  const base = mime.split(";")[0].trim().toLowerCase();
  for (const [ext, type] of Object.entries(TYPES)) {
    if (type.split(";")[0] === base && ext !== "jpeg") return ext;
  }
  return "bin";
}
