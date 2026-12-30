import { drizzle } from "drizzle-orm/node-postgres";
import { attachDatabasePool } from "@vercel/functions";
import pg from "pg";
import * as schema from "./schema.js";
import { intEnv, onVercel, requireEnv } from "../config.js";
import { errorFields, log } from "../lib/log.js";

const connectionString = requireEnv("DATABASE_URL");
const isLocal = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(connectionString);

export const pool = new pg.Pool({
  connectionString,
  // Each serverless instance has its own pool, so keep it small and let Neon's pooler fan in.
  max: intEnv("DB_POOL_MAX", onVercel ? 4 : 10),
  idleTimeoutMillis: onVercel ? 5_000 : 30_000,
  connectionTimeoutMillis: 5_000,
  ssl: isLocal ? false : { rejectUnauthorized: true },
});

// Without a listener, an idle connection dropped by the server would crash the process.
pool.on("error", (err) => log("error", "idle database connection failed", errorFields(err)));
if (onVercel) attachDatabasePool(pool);

export const db = drizzle(pool, { schema });

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Executor = typeof db | Tx;

/** Joins the caller's transaction, or opens one. */
export function inTx<T>(tx: Tx | undefined, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return tx ? fn(tx) : db.transaction(fn);
}

export * from "./schema.js";
