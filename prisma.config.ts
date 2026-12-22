import dotenv from "dotenv";
import { defineConfig } from "prisma/config";

const envPath = process.env.DOTENV_CONFIG_PATH || ".env";
dotenv.config({ path: envPath });

const cliDbUrl =
  process.env.DIRECT_URL ||
  process.env.DATABASE_URL ||
  "postgresql://postgres:postgres@localhost:5432/postgres";

try {
  const parsed = new URL(cliDbUrl);
  const projectRef = decodeURIComponent(parsed.username).split(".")[1] || "-";
  console.log(`[Prisma CLI] env=${envPath} project=${projectRef} host=${parsed.host}`);
} catch {
  // Ignore malformed placeholder URL
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    // For migrations and CLI tools, connect directly using DIRECT_URL
    url: cliDbUrl,
  },
});
