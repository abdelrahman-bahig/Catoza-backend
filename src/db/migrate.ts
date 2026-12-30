import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import path from "path";
import { fileURLToPath } from "url";
import { pool } from "./index.js";

const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

/**
 * The first two migrations were once applied by a script that kept no record. For a database in
 * that state, record what its schema shows is already there so only newer migrations run.
 */
async function baselineLegacyDatabase() {
  const { rows } = await pool.query(`
    SELECT to_regclass('public.users') IS NOT NULL AS has_schema,
           to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS has_journal,
           EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = 'public' AND table_name = 'users'
                     AND column_name = 'instapay_username') AS has_instapay`);
  const state = rows[0];
  if (!state.has_schema) return;
  if (state.has_journal) {
    const { rows: applied } = await pool.query("SELECT 1 FROM drizzle.__drizzle_migrations LIMIT 1");
    if (applied.length > 0) return;
  }

  const legacy = readMigrationFiles({ migrationsFolder }).slice(0, state.has_instapay ? 2 : 1);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("CREATE SCHEMA IF NOT EXISTS drizzle");
    await client.query(`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations
      (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`);
    for (const m of legacy) {
      await client.query(
        "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
        [m.hash, m.folderMillis]
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  console.log(`Recorded ${legacy.length} previously applied migration(s).`);
}

export async function runMigrations() {
  await baselineLegacyDatabase();
  await migrate(drizzle(pool), { migrationsFolder });
  console.log("Migrations are up to date.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runMigrations()
    .then(() => pool.end())
    .catch((err) => {
      console.error("Migration failed:", err.cause?.message ?? err.message);
      process.exit(1);
    });
}
