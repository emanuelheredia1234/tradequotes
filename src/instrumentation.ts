/** Runs once when a server process starts. */
export async function register(): Promise<void> {
  // The framework replaces this variable at build time; the check keeps Node-only code out of other runtimes.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { boot } = await import("./server/boot");
  boot();
}
