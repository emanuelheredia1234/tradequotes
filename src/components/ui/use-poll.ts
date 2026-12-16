"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client/api";

interface Options<T> {
  /** Poll only while true (for example while a job is still running). */
  enabled: boolean;
  /** Milliseconds between requests. Grows by half after each unchanged answer, up to `maxIntervalMs`. */
  intervalMs?: number;
  maxIntervalMs?: number;
  /** Return true to stop polling (work finished). */
  done?: (data: T) => boolean;
  onData?: (data: T) => void;
}

/**
 * Re-reads a JSON endpoint while background work is in progress. Pauses while
 * the tab is hidden and backs off, so an open dashboard does not keep the
 * server (and its database) busy for nothing.
 */
export function usePoll<T>(path: string | null, opts: Options<T>): { data: T | null; error: boolean } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState(false);
  // Callbacks are read through a ref so a new closure on every render does not restart the polling loop.
  const latest = useRef(opts);
  useEffect(() => {
    latest.current = opts;
  });

  const { enabled } = opts;
  useEffect(() => {
    if (!path || !enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const base = latest.current.intervalMs ?? 2500;
    const max = latest.current.maxIntervalMs ?? 15_000;
    let delay = base;
    let previous = "";

    const schedule = () => {
      if (!stopped) timer = setTimeout(tick, delay);
    };

    async function tick() {
      if (document.hidden) return schedule();
      try {
        const next = await api<T>(path as string, { signal: controller.signal });
        if (stopped) return;
        const serialized = JSON.stringify(next);
        delay = serialized === previous ? Math.min(max, Math.round(delay * 1.5)) : base;
        previous = serialized;
        setData(next);
        setError(false);
        latest.current.onData?.(next);
        if (latest.current.done?.(next)) return;
      } catch (err) {
        if (stopped || (err instanceof DOMException && err.name === "AbortError")) return;
        setError(true);
        delay = Math.min(max, delay * 2);
      }
      schedule();
    }

    const onVisible = () => {
      if (!document.hidden && !stopped) {
        clearTimeout(timer);
        delay = base;
        void tick();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    void tick();

    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [path, enabled]);

  return { data, error };
}
