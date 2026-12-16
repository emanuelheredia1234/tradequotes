import "server-only";
import type { StorageDriver } from "./index";
import { contentTypeForKey } from "./content-type";

/** Recently read objects, so a browser seeking through a video does not re-download it for every range request. */
const cache = new Map<string, { data: Buffer; at: number }>();
const CACHE_BYTES = 96 * 1024 * 1024;

function remember(key: string, data: Buffer): void {
  cache.set(key, { data, at: Date.now() });
  let total = 0;
  for (const v of cache.values()) total += v.data.length;
  if (total <= CACHE_BYTES) return;
  for (const [k] of [...cache.entries()].sort((a, b) => a[1].at - b[1].at)) {
    if (total <= CACHE_BYTES) break;
    total -= cache.get(k)!.data.length;
    cache.delete(k);
  }
}

/**
 * Replit App Storage (Google Cloud Storage bucket managed by Replit). The
 * workspace and the published app share one bucket, so every key is stored
 * under an environment prefix. Throws when the project has no bucket.
 */
export async function replitDriver(bucketId: string | undefined, prefix: "prod" | "dev"): Promise<StorageDriver> {
  const { Client } = await import("@replit/object-storage");
  const client = bucketId ? new Client({ bucketId }) : new Client();
  const full = (key: string) => prefix + "/" + key;
  // Fails fast (and lets the caller fall back) when no bucket is attached to this project.
  const probe = await client.exists(full("healthcheck.json"));
  if (!probe.ok) throw new Error(String((probe.error as { message?: string })?.message ?? probe.error));

  async function read(rawKey: string): Promise<Buffer | null> {
    const key = full(rawKey);
    const hit = cache.get(key);
    if (hit) {
      hit.at = Date.now();
      return hit.data;
    }
    const result = await client.downloadAsBytes(key);
    if (!result.ok) {
      const status = (result.error as { statusCode?: number } | undefined)?.statusCode;
      if (status === 404) return null;
      const exists = await client.exists(key);
      if (exists.ok && !exists.value) return null;
      throw new Error("App Storage download failed: " + String((result.error as { message?: string })?.message ?? result.error));
    }
    const data = result.value[0];
    remember(key, data);
    return data;
  }

  return {
    name: "replit",
    persistent: true,
    async put(rawKey, data) {
      const key = full(rawKey);
      // Media is already compressed; storing it gzipped would only cost CPU.
      const result = await client.uploadFromBytes(key, data, { compress: false });
      if (!result.ok) throw new Error("App Storage upload failed: " + String((result.error as { message?: string })?.message ?? result.error));
      remember(key, data);
    },
    async get(key) {
      const data = await read(key);
      return data ? { data, contentType: contentTypeForKey(key), size: data.length } : null;
    },
    async getRange(key, start, end) {
      const data = await read(key);
      if (!data) return null;
      return { data: data.subarray(start, Math.min(end, data.length - 1) + 1), contentType: contentTypeForKey(key), total: data.length };
    },
    async head(key) {
      const data = await read(key);
      return data ? { contentType: contentTypeForKey(key), size: data.length } : null;
    },
    async delete(rawKey) {
      const key = full(rawKey);
      cache.delete(key);
      const result = await client.delete(key, { ignoreNotFound: true });
      if (!result.ok) throw new Error("App Storage delete failed: " + String((result.error as { message?: string })?.message ?? result.error));
    },
  };
}
