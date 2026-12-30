import crypto from "crypto";
import { and, eq } from "drizzle-orm";
import { db, syncOperations, Tx } from "../db/index.js";
import { ApiError } from "../errors.js";
import { canonicalJson, toJson } from "./json.js";

/**
 * Runs `fn` at most once per user and key, storing its result in the same transaction.
 *
 * The key row is inserted first, so a concurrent duplicate waits on the primary key and
 * then sees the finished result. If `fn` throws, the claim rolls back and can be retried.
 */
export async function runOnce<T>(
  userId: string,
  key: string,
  request: unknown,
  fn: (tx: Tx) => Promise<T>
): Promise<{ replayed: boolean; result: T }> {
  const payloadHash = crypto.createHash("sha256").update(canonicalJson(request)).digest("hex");
  const thisKey = and(eq(syncOperations.userId, userId), eq(syncOperations.operationId, key));

  return db.transaction(async (tx) => {
    const claimed = await tx
      .insert(syncOperations)
      .values({ userId, operationId: key, payloadHash, resultJson: {} })
      .onConflictDoNothing()
      .returning({ key: syncOperations.operationId });

    if (claimed.length === 0) {
      const [existing] = await tx.select().from(syncOperations).where(thisKey);
      if (existing?.payloadHash !== payloadHash) {
        throw ApiError.conflict("This key was already used for a different request", "IDEMPOTENCY_KEY_REUSED");
      }
      return { replayed: true, result: existing.resultJson as T };
    }

    const result = await fn(tx);
    await tx.update(syncOperations).set({ resultJson: toJson(result) }).where(thisKey);
    return { replayed: false, result };
  });
}

/** For creates over HTTP, where the key is optional. */
export async function createOnce<T>(
  userId: string,
  key: string | undefined,
  request: unknown,
  fn: (tx: Tx) => Promise<T>
): Promise<{ replayed: boolean; result: T }> {
  return key ? runOnce(userId, key, request, fn) : { replayed: false, result: await db.transaction(fn) };
}
