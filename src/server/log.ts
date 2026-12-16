import "server-only";
import { env } from "./env";

type Level = "debug" | "info" | "warn" | "error";
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
let threshold: number | null = null;

/** Read on first use, so tests that adjust the environment before logging anything are honoured. */
function currentThreshold(): number {
  if (threshold === null) {
    let level: Level = "info";
    try {
      const e = env();
      level = e.LOG_LEVEL ?? (e.NODE_ENV === "test" ? "error" : "info");
    } catch {
      // An invalid setting is reported by the code that needs it; logging keeps working at the default level.
    }
    threshold = order[level];
  }
  return threshold;
}

function emit(level: Level, scope: string, message: string, extra?: Record<string, unknown>) {
  if (order[level] < currentThreshold()) return;
  const line = `[${scope}] ${message}`;
  const args: unknown[] = extra && Object.keys(extra).length ? [line, extra] : [line];
  if (level === "error") console.error(...args);
  else if (level === "warn") console.warn(...args);
  else console.log(...args);
}

/** Tiny scoped logger. Never pass secrets, tokens or full customer records. */
export function logger(scope: string) {
  return {
    debug: (m: string, e?: Record<string, unknown>) => emit("debug", scope, m, e),
    info: (m: string, e?: Record<string, unknown>) => emit("info", scope, m, e),
    warn: (m: string, e?: Record<string, unknown>) => emit("warn", scope, m, e),
    error: (m: string, e?: Record<string, unknown>) => emit("error", scope, m, e),
  };
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === "string" ? err : "Unknown error";
}
