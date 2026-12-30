import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { sql } from "drizzle-orm";
import { isProduction } from "../config.js";
import { db } from "../db/index.js";
import { errorFields, log } from "../lib/log.js";
import { checkPush } from "./notification.service.js";
import { UploadService } from "./upload.service.js";

export interface ServiceHealth {
  status: "ok" | "error" | "not_configured";
  latencyMs: number;
}

const TIMEOUT_MS = 4_000;
/** The endpoint is public, so results are reused briefly to keep callers from generating R2 and Google traffic. */
const EXTERNAL_CACHE_MS = 60_000;

/** A check throws when the service is broken and returns false when it isn't set up. */
type Check = { run: () => Promise<boolean>; cacheMs: number };

const checks = {
  database: {
    cacheMs: 0,
    run: async () => {
      await db.execute(sql`SELECT 1`);
      return true;
    },
  },
  /** Fails when the code was deployed before its migrations were run. */
  schema: {
    cacheMs: 0,
    run: async () => {
      await db.execute(sql`SELECT txid FROM change_log LIMIT 0`);
      await db.execute(sql`SELECT 1 FROM sync_state, rate_limits, google_accounts LIMIT 0`);
      await db.execute(sql`SELECT language FROM devices LIMIT 0`);
      await db.execute(sql`SELECT u.vodafone_number, h.wifi_name, s.method FROM users u, households h, settlements s LIMIT 0`);
      return true;
    },
  },
  storage: {
    cacheMs: EXTERNAL_CACHE_MS,
    run: async () => {
      const s3 = UploadService.getS3Client();
      if (!s3) {
        if (isProduction) throw new Error("R2 credentials are not configured");
        return false; // development stores files on local disk
      }
      // Listing one object proves the endpoint, credentials and bucket all work.
      await s3.send(new ListObjectsV2Command({ Bucket: UploadService.getR2Config().bucket, MaxKeys: 1 }), {
        abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return true;
    },
  },
  push: { cacheMs: EXTERNAL_CACHE_MS, run: checkPush },
} satisfies Record<string, Check>;

export type ServiceName = keyof typeof checks;
export const SERVICE_NAMES = Object.keys(checks) as ServiceName[];

const cache = new Map<ServiceName, { until: number; result: Promise<ServiceHealth> }>();

async function run(name: ServiceName): Promise<ServiceHealth> {
  const start = performance.now();
  let status: ServiceHealth["status"];
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Health check timed out")), TIMEOUT_MS);
    });
    status = (await Promise.race([checks[name].run(), timeout])) ? "ok" : "not_configured";
  } catch (err) {
    // Details stay in the log: they can name hosts, buckets and accounts.
    log("error", "health check failed", { service: name, ...errorFields(err) });
    status = "error";
  } finally {
    clearTimeout(timer);
  }
  return { status, latencyMs: Math.round(performance.now() - start) };
}

export class HealthService {
  static check(name: ServiceName): Promise<ServiceHealth> {
    const cached = cache.get(name);
    if (cached && cached.until > Date.now()) return cached.result;
    const result = run(name);
    if (checks[name].cacheMs > 0) cache.set(name, { until: Date.now() + checks[name].cacheMs, result });
    return result;
  }

  static async checkAll(): Promise<Record<ServiceName, ServiceHealth>> {
    const results = await Promise.all(SERVICE_NAMES.map(async (name) => [name, await this.check(name)]));
    return Object.fromEntries(results);
  }

  static clearCache() {
    cache.clear();
  }
}
