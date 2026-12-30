import { and, asc, eq, gt, inArray, isNull, ne, sql, SQL } from "drizzle-orm";
import { z } from "zod";
import {
  awayPeriods,
  changeLog,
  choreAssignments,
  chores,
  db,
  Executor,
  expenses,
  households,
  memberships,
  notes,
  polls,
  recurringTemplates,
  settlements,
  shoppingItems,
  Tx,
  users,
} from "../db/index.js";
import { ApiError, toApiError } from "../errors.js";
import { EntityType } from "../lib/access.js";
import { runOnce } from "../lib/idempotency.js";
import { errorFields, log } from "../lib/log.js";
import { presentExpense, settlementVisibleTo } from "../lib/privacy.js";
import * as schemas from "../schemas.js";
import { ExpenseService, withShares } from "./expense.service.js";
import { HouseholdLifeService, noteReadableBy, withOptions } from "./household-life.service.js";
import { householdColumns } from "./household.service.js";
import { Notifications } from "./notification.service.js";
import { presentRecurring } from "./recurring.service.js";
import { SettlementService } from "./settlement.service.js";

export interface SyncPushOperation {
  operationId: string;
  householdId: string;
  entityType: "expense" | "settlement" | "note" | "shopping_item";
  entityId: string;
  op: "create" | "update" | "delete";
  baseVersion: number;
  payload: Record<string, unknown>;
}

export interface SyncOpResult {
  operationId: string;
  status: "applied" | "duplicate" | "conflict" | "rejected";
  code?: string;
  error?: string;
  /** True when the server failed rather than refused: keep the operation and send it again. */
  retryable?: boolean;
  version?: number;
  serverEntity?: unknown;
}

type Entity = { id: string; householdId: string; version: number };

const PULL_LIMIT = 100;
const SNAPSHOT_EXPENSES = 500;

/** Offline clients often send unset fields as null; on create that means "use the default". */
const withoutNulls = (payload: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== null));

const settlementDecision = z.object({ status: z.enum(["confirmed", "rejected"]) });

/** `announce` sends the notifications for a change. Call it once the change is committed. */
type Applied = { entity: Entity; announce?: () => void };

/** Applies one operation through the same services and validation as the REST routes. */
async function apply(tx: Tx, userId: string, op: SyncPushOperation): Promise<Applied> {
  const { householdId, entityId: id, baseVersion, payload } = op;
  switch (`${op.entityType}:${op.op}` as const) {
    case "expense:create": {
      const defaults = { payerId: userId, title: "Untitled Expense" };
      const input = schemas.createExpense.parse({ ...defaults, ...withoutNulls(payload) });
      const entity = await ExpenseService.createExpense({ ...input, id, householdId, createdBy: userId }, tx);
      return { entity, announce: () => Notifications.expenseCreated(entity, userId) };
    }
    case "expense:update": {
      const data = schemas.updateExpense.parse({ ...payload, baseVersion });
      const { expense, previousIds } = await ExpenseService.updateExpense(id, userId, data, tx);
      return {
        entity: expense,
        announce: previousIds && (() => Notifications.expenseChanged(expense, userId, previousIds)),
      };
    }
    case "expense:delete": {
      // the ledger keeps history, so deleting an expense cancels it
      const { expense, changed } = await ExpenseService.cancelExpense(id, userId, tx, baseVersion);
      return { entity: expense, announce: changed ? () => Notifications.expenseCancelled(expense, userId) : undefined };
    }

    case "settlement:create": {
      const input = schemas.createSettlement.parse(withoutNulls(payload));
      const entity = await SettlementService.createSettlement({ ...input, id, householdId, createdBy: userId }, tx);
      return { entity, announce: () => Notifications.settlement(entity, userId) };
    }
    case "settlement:update":
    case "settlement:delete": {
      const status = op.op === "delete" ? "rejected" : settlementDecision.parse(payload).status;
      const { settlement, changed } =
        status === "confirmed"
          ? await SettlementService.confirmSettlement(id, userId, tx)
          : await SettlementService.rejectSettlement(id, userId, tx);
      return { entity: settlement, announce: changed ? () => Notifications.settlement(settlement, userId) : undefined };
    }

    case "note:create": {
      const input = schemas.createNote.parse(withoutNulls(payload));
      const entity = await HouseholdLifeService.createNote({ ...input, id, householdId, authorId: userId }, tx);
      return { entity, announce: () => Notifications.noteReceived(entity, userId) };
    }
    case "note:update":
      return {
        entity: await HouseholdLifeService.updateNote(
          id,
          userId,
          schemas.updateNote.parse({ ...payload, baseVersion }),
          tx
        ),
      };
    case "note:delete":
      return { entity: await HouseholdLifeService.deleteNote(id, userId, tx, baseVersion) };

    case "shopping_item:create": {
      const input = schemas.createShoppingItem.parse(withoutNulls(payload));
      return {
        entity: await HouseholdLifeService.addShoppingItem({ ...input, id, householdId, addedBy: userId }, tx),
      };
    }
    case "shopping_item:update": {
      const data = schemas.updateShoppingItem.parse({ ...payload, baseVersion });
      return { entity: await HouseholdLifeService.updateShoppingItem(id, userId, data, tx) };
    }
    case "shopping_item:delete":
      return { entity: await HouseholdLifeService.deleteShoppingItem(id, userId, tx) };
  }
}

/** Results are stored for replays, including ones from before shares were private. */
function presentResult(op: SyncPushOperation, entity: Entity, userId: string): unknown {
  return op.entityType === "expense" && "shares" in entity
    ? presentExpense(entity as Entity & Parameters<typeof presentExpense>[0], userId)
    : entity;
}

/**
 * Loads the current state of entities as the user may see them. Both pull and snapshot use
 * this, so an entity always has the same shape. `where` picks the rows; deleted ones are left out.
 */
const loaders: Record<
  EntityType,
  (ex: Executor, userId: string, pick: { ids: string[] } | { householdId: string }) => Promise<{ id: string }[]>
> = {
  household: (ex, _u, pick) =>
    ex
      .select(householdColumns)
      .from(households)
      .where("ids" in pick ? inArray(households.id, pick.ids) : eq(households.id, pick.householdId)),
  membership: (ex, _u, pick) =>
    ex
      .select({
        id: memberships.id,
        householdId: memberships.householdId,
        userId: memberships.userId,
        role: memberships.role,
        status: memberships.status,
        version: memberships.version,
        joinedAt: memberships.joinedAt,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        instapayLink: users.instapayLink,
        instapayUsername: users.instapayUsername,
        vodafoneNumber: users.vodafoneNumber,
      })
      .from(memberships)
      .innerJoin(users, eq(memberships.userId, users.id))
      .where(picked(pick, memberships)),
  expense: async (ex, userId, pick) =>
    withShares(
      ex,
      await ex.select().from(expenses).where(and(picked(pick, expenses), isNull(expenses.deletedAt))),
      userId
    ),
  settlement: (ex, userId, pick) =>
    ex.select().from(settlements).where(and(picked(pick, settlements), settlementVisibleTo(userId))),
  note: (ex, userId, pick) =>
    ex
      .select()
      .from(notes)
      .where(and(picked(pick, notes), isNull(notes.deletedAt), noteReadableBy(userId))),
  shopping_item: (ex, _u, pick) =>
    ex
      .select()
      .from(shoppingItems)
      .where(and(picked(pick, shoppingItems), isNull(shoppingItems.deletedAt))),
  chore: (ex, _u, pick) => ex.select().from(chores).where(picked(pick, chores)),
  chore_assignment: async (ex, _u, pick) =>
    (
      await ex
        .select({ assignment: choreAssignments, householdId: chores.householdId })
        .from(choreAssignments)
        .innerJoin(chores, eq(choreAssignments.choreId, chores.id))
        .where(
          "ids" in pick
            ? inArray(choreAssignments.id, pick.ids)
            : and(
                eq(chores.householdId, pick.householdId),
                // Finished chores older than this only matter as history, which has its own endpoint.
                sql`(${choreAssignments.status} = 'pending' OR ${choreAssignments.updatedAt} > now() - interval '90 days')`
              )
        )
    ).map((r) => ({ ...r.assignment, householdId: r.householdId })),
  poll: async (ex, _u, pick) => withOptions(ex, await ex.select().from(polls).where(picked(pick, polls))),
  away_period: (ex, _u, pick) => ex.select().from(awayPeriods).where(picked(pick, awayPeriods)),
  recurring_template: async (ex, userId, pick) =>
    (
      await ex
        .select()
        .from(recurringTemplates)
        .where(and(picked(pick, recurringTemplates), isNull(recurringTemplates.deletedAt)))
    ).map((r) => presentRecurring(r, userId)),
};

type HouseholdTable =
  | typeof memberships
  | typeof expenses
  | typeof settlements
  | typeof notes
  | typeof shoppingItems
  | typeof chores
  | typeof polls
  | typeof awayPeriods
  | typeof recurringTemplates;

function picked(pick: { ids: string[] } | { householdId: string }, table: HouseholdTable): SQL {
  return "ids" in pick ? inArray(table.id, pick.ids) : eq(table.householdId, pick.householdId);
}

/**
 * Sequence numbers are handed out before commit, so a higher one can become visible first.
 * Only rows older than every open transaction are safe to move a cursor past. The age check
 * covers databases restored elsewhere, where stored transaction ids mean nothing.
 */
const settled = sql`(${changeLog.txid} < pg_snapshot_xmin(pg_current_snapshot())
  OR ${changeLog.txid} IS NULL
  OR ${changeLog.createdAt} < now() - interval '5 minutes')`;

export class SyncService {
  /** Applies operations in order. Each stands alone, so one bad operation never blocks the rest. */
  static async push(userId: string, operations: SyncPushOperation[]): Promise<SyncOpResult[]> {
    const householdIds = [...new Set(operations.map((op) => op.householdId))];
    const joined = householdIds.length
      ? await db
          .select({ householdId: memberships.householdId })
          .from(memberships)
          .where(
            and(
              eq(memberships.userId, userId),
              inArray(memberships.householdId, householdIds),
              ne(memberships.status, "left")
            )
          )
      : [];
    const allowed = new Set(joined.map((m) => m.householdId));

    const results: SyncOpResult[] = [];
    for (const op of operations) {
      const { operationId } = op;
      if (!allowed.has(op.householdId)) {
        results.push({
          operationId,
          status: "rejected",
          code: "NOT_A_MEMBER",
          error: "User is not an active member of this household",
        });
        continue;
      }
      try {
        const { operationId: _id, ...request } = op;
        let announce: Applied["announce"]; // stays unset for a repeat, which was announced the first time
        const { replayed, result } = await runOnce(userId, operationId, request, async (tx) => {
          const { entity, ...applied } = await apply(tx, userId, op);
          // Access was checked against the entity's real household; the operation must name the same one.
          if (entity.householdId !== op.householdId) throw ApiError.notFound();
          announce = applied.announce;
          return entity;
        });
        announce?.();
        results.push({
          operationId,
          status: replayed ? "duplicate" : "applied",
          version: result.version,
          serverEntity: presentResult(op, result, userId),
        });
      } catch (err) {
        results.push(this.failure(op, err));
      }
    }
    return results;
  }

  private static failure(op: SyncPushOperation, err: unknown): SyncOpResult {
    const { operationId } = op;
    const known = toApiError(err);
    if (known?.code === "VERSION_CONFLICT") {
      const { currentVersion, serverEntity } = known.details as { currentVersion: number; serverEntity: Entity };
      // A stale id from another household must not reveal that entity.
      if (serverEntity.householdId === op.householdId) {
        return { operationId, status: "conflict", code: known.code, version: currentVersion, serverEntity };
      }
    }
    if (known) return { operationId, status: "rejected", code: known.code, error: known.message };

    log("error", "sync operation failed", { operationId, ...errorFields(err) });
    return {
      operationId,
      status: "rejected",
      code: "INTERNAL_ERROR",
      error: "Failed to process operation",
      retryable: true,
    };
  }

  static async pull(userId: string, cursor: bigint) {
    const joined = await db
      .select({ householdId: memberships.householdId })
      .from(memberships)
      .where(and(eq(memberships.userId, userId), ne(memberships.status, "left")));
    // Clients compare this with what they hold and drop households they are no longer in.
    const householdIds = joined.map((m) => m.householdId);
    const page = { changes: [] as unknown[], nextCursor: cursor.toString(), hasMore: false, householdIds };
    if (householdIds.length === 0) return { ...page, resyncRequired: false };

    // One transaction, so the entities loaded are at least as new as the changes naming them.
    return db.transaction(
      async (tx) => {
        const { rows: state } = await tx.execute<{ pruned: string }>(
          sql`SELECT coalesce(max(pruned_through), 0)::text AS pruned FROM sync_state`
        );
        if (cursor < BigInt(state[0].pruned)) return { ...page, resyncRequired: true };

        const rows = await tx
          .select({
            seq: changeLog.seq,
            householdId: changeLog.householdId,
            entityType: changeLog.entityType,
            entityId: changeLog.entityId,
            op: changeLog.op,
            version: changeLog.version,
            createdAt: changeLog.createdAt,
          })
          .from(changeLog)
          .where(and(inArray(changeLog.householdId, householdIds), gt(changeLog.seq, cursor), settled))
          .orderBy(asc(changeLog.seq))
          .limit(PULL_LIMIT);
        if (rows.length === 0) return { ...page, resyncRequired: false };

        // Only the latest change per entity matters, because `data` is its current state.
        const latest = new Map(rows.map((r) => [`${r.entityType}:${r.entityId}`, r]));
        const changes = [...latest.values()].sort((a, b) => (a.seq < b.seq ? -1 : 1));

        const data = new Map<string, unknown>();
        for (const [type, group] of Map.groupBy(changes, (c) => c.entityType as EntityType)) {
          const load = loaders[type];
          if (!load) continue;
          for (const entity of await load(tx, userId, { ids: group.map((c) => c.entityId) })) {
            data.set(`${type}:${entity.id}`, entity);
          }
        }

        // Joining a household exposes history from before the cursor, which only a snapshot has.
        const justJoined = changes.some((c) => {
          if (c.entityType !== "membership") return false;
          const m = data.get(`membership:${c.entityId}`) as { userId: string; joinedAt: Date } | undefined;
          return cursor > 0n && m?.userId === userId && m.joinedAt.getTime() === c.createdAt.getTime();
        });
        if (justJoined) return { ...page, resyncRequired: true };

        const hidden = await this.hiddenNotes(tx, userId, changes);
        // Settlements are never deleted, so one that didn't load is one the user may not know about.
        const visible = (c: (typeof changes)[number]) =>
          !hidden.has(c.entityId) && (c.entityType !== "settlement" || data.has(`settlement:${c.entityId}`));
        return {
          ...page,
          changes: changes
            .filter(visible)
            .map((c) => {
              const entity = data.get(`${c.entityType}:${c.entityId}`) ?? null;
              return { ...c, op: entity ? "upsert" : "delete", data: entity };
            }),
          nextCursor: rows[rows.length - 1].seq.toString(),
          hasMore: rows.length === PULL_LIMIT,
          resyncRequired: false,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  /**
   * Private notes the user can't read, whose existence shouldn't show up either.
   * IS NOT TRUE rather than NOT: a note without a recipient makes the condition null.
   */
  private static async hiddenNotes(tx: Tx, userId: string, changes: { entityType: string; entityId: string }[]) {
    const ids = changes.filter((c) => c.entityType === "note").map((c) => c.entityId);
    if (ids.length === 0) return new Set<string>();
    const rows = await tx
      .select({ id: notes.id })
      .from(notes)
      .where(and(inArray(notes.id, ids), sql`${noteReadableBy(userId)} IS NOT TRUE`));
    return new Set(rows.map((r) => r.id));
  }

  /**
   * Everything a client needs to start over with one household. Expenses are paged by id;
   * the first page also carries all other entities and the cursor to continue pulling from.
   */
  static async snapshot(userId: string, householdId: string, afterExpenseId?: string) {
    return db.transaction(
      async (tx) => {
        const rows = await tx
          .select()
          .from(expenses)
          .where(
            and(
              eq(expenses.householdId, householdId),
              isNull(expenses.deletedAt),
              afterExpenseId ? gt(expenses.id, afterExpenseId) : undefined
            )
          )
          .orderBy(asc(expenses.id))
          .limit(SNAPSHOT_EXPENSES);
        const page = {
          householdId,
          expenses: await withShares(tx, rows, userId),
          nextExpenseId: rows.length === SNAPSHOT_EXPENSES ? rows[rows.length - 1].id : null,
        };
        if (afterExpenseId) return page;

        const { rows: position } = await tx.execute<{ cursor: string }>(sql`
          SELECT greatest(
            (SELECT coalesce(max(seq), 0) FROM change_log WHERE ${settled}),
            (SELECT coalesce(max(pruned_through), 0) FROM sync_state)
          )::text AS cursor`);
        const load = (type: EntityType) => loaders[type](tx, userId, { householdId });
        return {
          ...page,
          cursor: position[0].cursor,
          household: (await load("household"))[0],
          members: await load("membership"),
          settlements: await load("settlement"),
          notes: await load("note"),
          shoppingItems: await load("shopping_item"),
          chores: await load("chore"),
          choreAssignments: await load("chore_assignment"),
          polls: await load("poll"),
          awayPeriods: await load("away_period"),
          recurringExpenses: await load("recurring_template"),
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }
}
