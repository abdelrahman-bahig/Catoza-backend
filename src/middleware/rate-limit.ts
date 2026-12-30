import crypto from "crypto";
import { lt, sql } from "drizzle-orm";
import { Request, RequestHandler } from "express";
import { db, rateLimits } from "../db/index.js";
import { ApiError } from "../errors.js";

/**
 * Fixed-window limit counted in Postgres, because serverless instances share no memory.
 * Used only on sign-in and invite routes, so normal traffic pays nothing for it.
 */
export function rateLimit(options: {
  name: string;
  max: number;
  windowSeconds: number;
  key: (req: Request) => string;
}): RequestHandler {
  return async (req, res, next) => {
    try {
      const key = crypto
        .createHash("sha256")
        .update(`${options.name}\n${options.key(req)}`)
        .digest("hex");
      const resetAt = sql`now() + make_interval(secs => ${options.windowSeconds})`;
      const [row] = await db
        .insert(rateLimits)
        .values({ key, count: 1, resetAt })
        .onConflictDoUpdate({
          target: rateLimits.key,
          set: {
            count: sql`CASE WHEN ${rateLimits.resetAt} <= now() THEN 1 ELSE ${rateLimits.count} + 1 END`,
            resetAt: sql`CASE WHEN ${rateLimits.resetAt} <= now() THEN ${resetAt} ELSE ${rateLimits.resetAt} END`,
          },
        })
        .returning();
      if (row.count > options.max) {
        const seconds = Math.max(1, Math.ceil((row.resetAt.getTime() - Date.now()) / 1000));
        res.setHeader("Retry-After", String(seconds));
        throw new ApiError(429, "RATE_LIMITED", "Too many attempts. Try again later.");
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export async function pruneRateLimits() {
  await db.delete(rateLimits).where(lt(rateLimits.resetAt, new Date()));
}
