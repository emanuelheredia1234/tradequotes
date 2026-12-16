import "server-only";

type Level = "debug" | "info" | "warn" | "error";
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const configured = (process.env.LOG_LEVEL as Level | undefined) ?? (process.env.NODE_ENV === "test" ? "error" : "info");
const threshold = order[configured] ?? 20;

function emit(level: Level, scope: string, message: string, extra?: Record<string, unknown>) {
  if (order[level] < threshold) return;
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
