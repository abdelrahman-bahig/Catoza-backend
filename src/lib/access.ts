import { and, eq, inArray, ne, SQL } from "drizzle-orm";
import { AnyPgColumn } from "drizzle-orm/pg-core";
import { changeLog, Executor, households, memberships, Tx } from "../db/index.js";
import { ApiError } from "../errors.js";

export type Role = "admin" | "member";

/**
 * Join condition that limits a query to households the user currently belongs to.
 * Entity lookups by id always go through it, so an outsider gets the same 404 as for
 * an id that doesn't exist.
 */
export function visibleTo(userId: string | AnyPgColumn, householdId: AnyPgColumn): SQL {
  return and(
    eq(memberships.householdId, householdId),
    eq(memberships.userId, userId),
    ne(memberships.status, "left")
  )!;
}

/** The user's role, or undefined if they don't currently belong to the household. */
export async function roleIn(ex: Executor, householdId: string, userId: string): Promise<Role | undefined> {
  const [row] = await ex
    .select({ role: memberships.role })
    .from(memberships)
    .where(
      and(
        eq(memberships.householdId, householdId),
        eq(memberships.userId, userId),
        ne(memberships.status, "left")
      )
    );
  return row?.role as Role | undefined;
}

/** Throws unless every user belongs to the household. Ids in `alsoAllowed` skip the check. */
export async function assertMembers(
  ex: Executor,
  householdId: string,
  userIds: string[],
  options: { includeLeft?: boolean; alsoAllowed?: Iterable<string> } = {}
) {
  const allowed = new Set(options.alsoAllowed ?? []);
  const wanted = [...new Set(userIds)].filter((id) => !allowed.has(id));
  if (wanted.length === 0) return;

  const rows = await ex
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.householdId, householdId),
        inArray(memberships.userId, wanted),
        options.includeLeft ? undefined : ne(memberships.status, "left")
      )
    );
  if (rows.length !== wanted.length) {
    const found = new Set(rows.map((r) => r.userId));
    throw ApiError.badRequest("Every user must be a member of this household", "NOT_HOUSEHOLD_MEMBERS", {
      userIds: wanted.filter((id) => !found.has(id)),
    });
  }
}

/** The household's currency. A household has one, so amounts can always be added together. */
export async function resolveCurrency(ex: Executor, householdId: string, requested?: string | null) {
  const [household] = await ex
    .select({ currency: households.currency })
    .from(households)
    .where(eq(households.id, householdId));
  if (!household) throw ApiError.notFound("Household not found");
  if (requested && requested.toUpperCase() !== household.currency.toUpperCase()) {
    throw ApiError.badRequest(`This household uses ${household.currency}`, "CURRENCY_MISMATCH");
  }
  return household.currency;
}

export function assertVersion(current: { version: number }, baseVersion: number | undefined) {
  if (baseVersion !== undefined && current.version !== baseVersion) {
    throw ApiError.conflict(
      `Version conflict: existing version is ${current.version}, base was ${baseVersion}`,
      "VERSION_CONFLICT",
      { currentVersion: current.version, serverEntity: current }
    );
  }
}

export type EntityType =
  | "household"
  | "membership"
  | "expense"
  | "settlement"
  | "note"
  | "shopping_item"
  | "chore"
  | "chore_assignment"
  | "poll"
  | "away_period"
  | "recurring_template";

/**
 * Appends to the sync feed. Call it after the entity's own write in the same transaction:
 * that write gives the transaction its id, which pull relies on for ordering.
 */
export async function recordChange(
  tx: Tx,
  entityType: EntityType,
  entity: { id: string; householdId: string; version?: number },
  op: "upsert" | "delete" = "upsert"
) {
  await tx.insert(changeLog).values({
    householdId: entity.householdId,
    entityType,
    entityId: entity.id,
    op,
    version: entity.version ?? 1,
  });
}
