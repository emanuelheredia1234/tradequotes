/**
 * Loads .env.local and .env for command-line scripts. Next.js reads these
 * files itself; plain Node does not. Import this before any server module.
 * Variables already set in the environment win.
 */
for (const file of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    // The file is optional.
  }
}
