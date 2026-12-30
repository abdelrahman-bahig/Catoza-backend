import { eq, or, SQL } from "drizzle-orm";
import { settlements } from "../db/index.js";
import { ApiError } from "../errors.js";

/**
 * Who may see what people owe. Everyone in a household sees each bill and its total, but a
 * share is a debt between its owner and the payer, so nobody else sees it. Whoever entered
 * an expense also sees its split, because they wrote it and must be able to correct it.
 */
type Bill = { payerId: string; createdBy?: string | null };
type Owned = { userId: string };

export const seesSplit = (bill: Bill, viewerId: string) =>
  bill.payerId === viewerId || bill.createdBy === viewerId;

export function visibleShares<S extends Owned>(bill: Bill, shares: S[], viewerId: string): S[] {
  return seesSplit(bill, viewerId) ? shares : shares.filter((s) => s.userId === viewerId);
}

/** `splitHidden` tells clients that `shares` is incomplete, so they must not send it back as the split. */
export function presentExpense<T extends Bill & { shares: Owned[] }>(expense: T, viewerId: string) {
  return {
    ...expense,
    shares: visibleShares(expense, expense.shares, viewerId) as T["shares"],
    splitHidden: !seesSplit(expense, viewerId),
  };
}

/** The history repeats the split: at the top level when created, and under `changes` when edited. */
export function presentEventDiff(bill: Bill, diff: unknown, viewerId: string): unknown {
  if (!diff || typeof diff !== "object") return diff;
  const result: Record<string, unknown> = { ...diff };
  if (Array.isArray(result.shares)) result.shares = visibleShares(bill, result.shares as Owned[], viewerId);
  if (result.changes) result.changes = presentEventDiff(bill, result.changes, viewerId);
  return result;
}

/**
 * Someone who can't see the whole split can't replace it: they would overwrite shares they don't
 * know about. Nor can they change the payer, or they could name themselves to see everything.
 */
export function assertMayChangeSplit(
  existing: Bill & { splitMethod: string },
  data: { payerId?: string; splitMethod?: string; participants?: unknown },
  actorId: string
) {
  if (seesSplit(existing, actorId)) return;
  if (
    data.participants !== undefined ||
    (data.payerId !== undefined && data.payerId !== existing.payerId) ||
    (data.splitMethod !== undefined && data.splitMethod !== existing.splitMethod)
  ) {
    throw ApiError.forbidden("Only the payer or whoever added this can change its payer or split", "SPLIT_HIDDEN");
  }
}

/** A payment is between its two parties, plus whoever recorded it for them. */
export function settlementVisibleTo(userId: string): SQL {
  return or(
    eq(settlements.fromUser, userId),
    eq(settlements.toUser, userId),
    eq(settlements.createdBy, userId)
  )!;
}
