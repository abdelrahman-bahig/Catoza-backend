import * as dotenv from "dotenv";

dotenv.config({ quiet: true } as dotenv.DotenvConfigOptions);

/** Values that used to be hardcoded fallbacks in this repository, so they are public knowledge. */
const KNOWN_INSECURE = new Set([
  "default_jwt_secret_dev",
  "default_jwt_refresh_secret_dev",
  "default_cron_secret_dev",
]);

/** Reads a required setting. The app refuses to start without it instead of using a default. */
export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable ${name}. See .env.example.`);
  }
  if (KNOWN_INSECURE.has(value)) {
    throw new Error(`${name} is set to a publicly known default. Generate a new secret.`);
  }
  return value;
}

export function intEnv(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Parses durations such as "15m", "12h" or "30d" into seconds. */
export function durationEnv(name: string, fallbackSeconds: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallbackSeconds;
  const match = /^(\d+)\s*([smhd]?)$/.exec(raw);
  const seconds = match
    ? Number(match[1]) * { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[match[2] as "" | "s" | "m" | "h" | "d"]
    : 0;
  if (!seconds) throw new Error(`${name} must look like 15m, 12h or 30d (got "${raw}")`);
  return seconds;
}

export const onVercel = Boolean(process.env.VERCEL);
export const isProduction = onVercel || process.env.NODE_ENV === "production";

/** Browser origins allowed to call the API. Native apps and same-origin pages don't need this. */
export const corsOrigins = (process.env.CORS_ORIGINS ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
