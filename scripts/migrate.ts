/**
 * Applies pending database migrations and exits.
 *
 *   npm run db:migrate
 *
 * The app also migrates by itself when it starts; this command is for running
 * migrations ahead of a deploy or checking that they apply cleanly.
 */
import "./_env";
import { closeDb, dbDriver, getDb } from "@/server/db/client";

try {
  await getDb();
  console.log(`Database is up to date (${await dbDriver()}).`);
} catch (err) {
  console.error("Migration failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await closeDb();
}
