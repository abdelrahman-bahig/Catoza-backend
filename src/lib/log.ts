type Level = "info" | "warn" | "error";

/** One JSON object per line, so Vercel's log search can filter on fields. */
export function log(level: Level, message: string, fields: Record<string, unknown> = {}) {
  if (process.env.LOG_LEVEL === "silent") return;
  const line = JSON.stringify({ level, message, time: new Date().toISOString(), ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export function errorFields(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { error: String(err) };
  // Drizzle's own message contains query parameters (user data); the driver's cause does not.
  const root = err.cause instanceof Error ? err.cause : err;
  return {
    error: root.message,
    errorName: root.name,
    errorCode: (root as { code?: string }).code,
    stack: root.stack,
  };
}
