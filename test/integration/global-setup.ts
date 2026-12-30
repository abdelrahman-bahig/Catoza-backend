import { execFileSync } from "child_process";
import pg from "pg";

/** Recreates the test database's schema from the migrations. */
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL!;
  if (!new URL(url).pathname.includes("test")) {
    throw new Error("TEST_DATABASE_URL is wiped before every run, so its database name must contain 'test'");
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query("DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  await client.end();
  execFileSync("npx", ["tsx", "src/db/migrate.ts"], { env: { ...process.env, DATABASE_URL: url } });
}
