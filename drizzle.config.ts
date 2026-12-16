import { defineConfig } from "drizzle-kit";

// Used only by `npm run db:generate` to turn src/server/db/schema.ts into SQL migrations.
// Migrations are applied automatically when the server boots (see src/server/db/migrate.ts).
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema.ts",
  out: "./drizzle",
  casing: "snake_case",
});
