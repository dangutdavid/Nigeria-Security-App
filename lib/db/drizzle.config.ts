import { defineConfig } from "drizzle-kit";
import { readFileSync } from "fs";
import path from "path";

// Like the API server, the migration job can read the URL from a mounted
// secret file (DATABASE_URL_FILE) instead of the environment.
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_FILE) {
  process.env.DATABASE_URL = readFileSync(process.env.DATABASE_URL_FILE, "utf8").replace(/\r?\n$/, "");
}

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL, ensure the database is provisioned");
}

export default defineConfig({
  schema: path.join(__dirname, "./src/schema/index.ts"),
  out: "./migrations",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
});
