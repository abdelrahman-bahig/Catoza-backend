/** BigInt has no JSON form; money always leaves the server as a decimal string. */
export function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

/** Converts a value to plain JSON data, for jsonb columns and stored results. */
export function toJson<T = unknown>(value: unknown): T {
  return JSON.parse(JSON.stringify(value ?? null, bigintReplacer)) as T;
}

/** JSON with sorted object keys, so equal payloads hash equally whatever their key order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(toJson(value), (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v
  );
}
