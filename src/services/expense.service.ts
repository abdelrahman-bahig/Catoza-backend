import { and, asc, desc, eq, gte, inArray, isNull, lt, ne } from "drizzle-orm";
import {
  db,
  Executor,
  expenseComments,
  expenseEvents,
  expenses,
  expenseShares,
  inTx,
  memberships,
  Tx,
  users,
} from "../db/index.js";
import { calculateShares, CalculatedShare, ParticipantShareInput, SplitMethod } from "../domain/index.js";
import { ApiError } from "../errors.js";
import { assertMembers, assertVersion, recordChange, resolveCurrency, roleIn, visibleTo } from "../lib/access.js";
import { toJson } from "../lib/json.js";
import { assertMayChangeSplit, presentEventDiff, presentExpense } from "../lib/privacy.js";
import { CreateExpense, ListExpenses, UpdateExpense } from "../schemas.js";

type Expense = typeof expenses.$inferSelect;

function shareRows(
  expenseId: string,
  method: SplitMethod,
  shares: CalculatedShare[],
  participants: ParticipantShareInput[]
) {
  const inputs = new Map(participants.map((p) => [p.userId, p]));
  return shares.map((s) => {
    const input = inputs.get(s.userId);
    const splitValue =
      method === "percentage" ? input?.percentage : method === "shares" ? input?.shares : undefined;
    return { expenseId, userId: s.userId, shareMinor: s.shareMinor, splitValue: splitValue ?? null };
  });
}

/** Loads an expense for changing it, locked so concurrent changes run one after another. */
async function lockExpense(tx: Tx, expenseId: string, actorId: string): Promise<Expense> {
  const [row] = await tx
    .select({ expense: expenses })
    .from(expenses)
    .innerJoin(memberships, visibleTo(actorId, expenses.householdId))
    .where(and(eq(expenses.id, expenseId), isNull(expenses.deletedAt)))
    .for("update", { of: expenses });
  if (!row) throw ApiError.notFound("Expense not found");
  return row.expense;
}

/** A receipt already used by another household can't be attached, or its link would leak. */
async function assertReceiptAvailable(ex: Executor, householdId: string, receiptUrl?: string | null) {
  if (!receiptUrl) return;
  const [other] = await ex
    .select({ id: expenses.id })
    .from(expenses)
    .where(and(eq(expenses.receiptUrl, receiptUrl), ne(expenses.householdId, householdId)))
    .limit(1);
  if (other) throw ApiError.badRequest("This receipt cannot be used", "INVALID_RECEIPT");
}

async function setStatus(
  tx: Tx,
  expense: Expense,
  actorId: string,
  status: "active" | "cancelled" | "disputed",
  event: "cancelled" | "disputed" | "resolved",
  details?: Record<string, unknown>
) {
  const [updated] = await tx
    .update(expenses)
    .set({ status, version: expense.version + 1, updatedAt: new Date() })
    .where(eq(expenses.id, expense.id))
    .returning();
  await tx.insert(expenseEvents).values({ expenseId: expense.id, type: event, actorId, diffJson: details });
  await recordChange(tx, "expense", updated);
  return updated;
}

export class ExpenseService {
  static async createExpense(
    input: CreateExpense & { id?: string; householdId: string; createdBy: string },
    outerTx?: Tx
  ) {
    const shares = calculateShares(input.amountMinor, input.splitMethod, input.participants);

    return inTx(outerTx, async (tx) => {
      const currency = await resolveCurrency(tx, input.householdId, input.currency);
      await assertMembers(tx, input.householdId, [
        input.payerId,
        ...input.participants.map((p) => p.userId),
      ]);
      await assertReceiptAvailable(tx, input.householdId, input.receiptUrl);

      const [expense] = await tx
        .insert(expenses)
        .values({
          id: input.id,
          householdId: input.householdId,
          payerId: input.payerId,
          createdBy: input.createdBy,
          title: input.title,
          notes: input.notes,
          amountMinor: input.amountMinor,
          currency,
          category: input.category,
          expenseDate: input.expenseDate ? new Date(input.expenseDate) : new Date(),
          splitMethod: input.splitMethod,
          receiptUrl: input.receiptUrl,
        })
        .onConflictDoNothing()
        .returning();

      if (!expense) {
        // Only possible with a client-chosen id: the client is retrying its own create.
        const [existing] = await tx
          .select()
          .from(expenses)
          .where(
            and(
              eq(expenses.id, input.id!),
              eq(expenses.householdId, input.householdId),
              eq(expenses.createdBy, input.createdBy)
            )
          );
        if (!existing) throw ApiError.conflict("This id is already in use", "ID_TAKEN");
        return (await withShares(tx, [existing], input.createdBy))[0];
      }

      await tx
        .insert(expenseShares)
        .values(shareRows(expense.id, input.splitMethod, shares, input.participants));
      await tx.insert(expenseEvents).values({
        expenseId: expense.id,
        type: "created",
        actorId: input.createdBy,
        diffJson: toJson({
          title: expense.title,
          amountMinor: expense.amountMinor,
          splitMethod: expense.splitMethod,
          shares,
        }),
      });
      await recordChange(tx, "expense", expense);
      return presentExpense({ ...expense, shares }, input.createdBy);
    });
  }

  static async getExpense(expenseId: string, actorId: string) {
    const [row] = await db
      .select({ expense: expenses })
      .from(expenses)
      .innerJoin(memberships, visibleTo(actorId, expenses.householdId))
      .where(and(eq(expenses.id, expenseId), isNull(expenses.deletedAt)));
    if (!row) throw ApiError.notFound("Expense not found");

    const [shares, events, comments] = await Promise.all([
      db
        .select({
          userId: expenseShares.userId,
          shareMinor: expenseShares.shareMinor,
          splitValue: expenseShares.splitValue,
          displayName: users.displayName,
          avatarUrl: users.avatarUrl,
        })
        .from(expenseShares)
        .innerJoin(users, eq(expenseShares.userId, users.id))
        .where(eq(expenseShares.expenseId, expenseId)),
      db
        .select({
          id: expenseEvents.id,
          type: expenseEvents.type,
          actorId: expenseEvents.actorId,
          actorName: users.displayName,
          diffJson: expenseEvents.diffJson,
          createdAt: expenseEvents.createdAt,
        })
        .from(expenseEvents)
        .innerJoin(users, eq(expenseEvents.actorId, users.id))
        .where(eq(expenseEvents.expenseId, expenseId))
        .orderBy(desc(expenseEvents.createdAt)),
      db
        .select({
          id: expenseComments.id,
          body: expenseComments.body,
          createdAt: expenseComments.createdAt,
          authorId: expenseComments.authorId,
          authorName: users.displayName,
          authorAvatar: users.avatarUrl,
        })
        .from(expenseComments)
        .innerJoin(users, eq(expenseComments.authorId, users.id))
        .where(and(eq(expenseComments.expenseId, expenseId), isNull(expenseComments.deletedAt)))
        .orderBy(asc(expenseComments.createdAt)),
    ]);

    return {
      ...presentExpense({ ...row.expense, shares }, actorId),
      events: events.map((e) => ({ ...e, diffJson: presentEventDiff(row.expense, e.diffJson, actorId) })),
      comments,
    };
  }

  static async listExpenses(householdId: string, viewerId: string, filters: ListExpenses) {
    const rows = await db
      .select({
        id: expenses.id,
        householdId: expenses.householdId,
        title: expenses.title,
        amountMinor: expenses.amountMinor,
        currency: expenses.currency,
        category: expenses.category,
        expenseDate: expenses.expenseDate,
        splitMethod: expenses.splitMethod,
        status: expenses.status,
        receiptUrl: expenses.receiptUrl,
        version: expenses.version,
        createdAt: expenses.createdAt,
        createdBy: expenses.createdBy,
        payerId: expenses.payerId,
        payerName: users.displayName,
      })
      .from(expenses)
      .innerJoin(users, eq(expenses.payerId, users.id))
      .where(
        and(
          eq(expenses.householdId, householdId),
          isNull(expenses.deletedAt),
          filters.category ? eq(expenses.category, filters.category) : undefined,
          filters.status ? eq(expenses.status, filters.status) : undefined,
          filters.from ? gte(expenses.expenseDate, new Date(filters.from)) : undefined,
          filters.to ? lt(expenses.expenseDate, new Date(filters.to)) : undefined
        )
      )
      // The id breaks ties so pages never repeat or skip a row.
      .orderBy(desc(expenses.expenseDate), desc(expenses.id))
      .limit(filters.limit)
      .offset(filters.offset);
    return withShares(db, rows, viewerId);
  }

  /** `previousIds` is who the expense concerned before, or undefined if nobody's balance changed. */
  static async updateExpense(expenseId: string, actorId: string, data: UpdateExpense, outerTx?: Tx) {
    return inTx(outerTx, async (tx) => {
      const existing = await lockExpense(tx, expenseId, actorId);
      assertVersion(existing, data.baseVersion);
      if (existing.status === "cancelled") {
        throw ApiError.conflict("A cancelled expense cannot be edited", "EXPENSE_CANCELLED");
      }
      assertMayChangeSplit(existing, data, actorId);

      const currentShares = await tx
        .select()
        .from(expenseShares)
        .where(eq(expenseShares.expenseId, expenseId));

      // People who have since left may stay on an expense they were already part of.
      await assertMembers(
        tx,
        existing.householdId,
        [...(data.payerId ? [data.payerId] : []), ...(data.participants ?? []).map((p) => p.userId)],
        { alsoAllowed: [existing.payerId, ...currentShares.map((s) => s.userId)] }
      );
      if (data.receiptUrl !== existing.receiptUrl) {
        await assertReceiptAvailable(tx, existing.householdId, data.receiptUrl);
      }

      const { baseVersion: _base, participants, expenseDate, ...fields } = data;
      const changes = Object.fromEntries(
        Object.entries({ ...fields, expenseDate: expenseDate && new Date(expenseDate) }).filter(
          ([, value]) => value !== undefined
        )
      ) as Partial<Expense>;

      const [updated] = await tx
        .update(expenses)
        .set({ ...changes, version: existing.version + 1, updatedAt: new Date() })
        .where(eq(expenses.id, expenseId))
        .returning();

      let newShares: CalculatedShare[] | undefined;
      // Compared with the old values, because clients may send the whole form when only the title changed.
      if (
        participants ||
        updated.amountMinor !== existing.amountMinor ||
        updated.splitMethod !== existing.splitMethod
      ) {
        const method = updated.splitMethod as SplitMethod;
        if (!participants && method !== "equal" && (method === "exact" || method !== existing.splitMethod)) {
          throw ApiError.badRequest(
            `Send participants when changing a "${method}" split`,
            "PARTICIPANTS_REQUIRED"
          );
        }
        const inputs: ParticipantShareInput[] =
          participants ??
          currentShares.map((s) => ({
            userId: s.userId,
            percentage: method === "percentage" ? (s.splitValue ?? undefined) : undefined,
            shares: method === "shares" ? (s.splitValue ?? undefined) : undefined,
          }));
        newShares = calculateShares(updated.amountMinor, method, inputs);
        await tx.delete(expenseShares).where(eq(expenseShares.expenseId, expenseId));
        await tx.insert(expenseShares).values(shareRows(expenseId, method, newShares, inputs));
      }

      await tx.insert(expenseEvents).values({
        expenseId,
        type: "edited",
        actorId,
        diffJson: toJson({
          previousVersion: existing.version,
          changes: { ...changes, ...(newShares && { shares: newShares }) },
          previous: Object.fromEntries(
            Object.keys(changes).map((key) => [key, existing[key as keyof Expense]])
          ),
        }),
      });
      await recordChange(tx, "expense", updated);

      const before = currentShares.map(({ userId, shareMinor }) => ({ userId, shareMinor }));
      const shares = newShares ?? before;
      const owed = new Map(before.map((s) => [s.userId, s.shareMinor]));
      const moneyChanged =
        updated.payerId !== existing.payerId ||
        updated.amountMinor !== existing.amountMinor ||
        shares.length !== before.length ||
        shares.some((s) => owed.get(s.userId) !== s.shareMinor);
      return {
        expense: presentExpense({ ...updated, shares }, actorId),
        previousIds: moneyChanged ? [existing.payerId, ...owed.keys()] : undefined,
      };
    });
  }

  static async cancelExpense(expenseId: string, actorId: string, outerTx?: Tx, baseVersion?: number) {
    return inTx(outerTx, async (tx) => {
      const existing = await lockExpense(tx, expenseId, actorId);
      if (existing.status === "cancelled") return { expense: existing, changed: false };
      assertVersion(existing, baseVersion);
      return { expense: await setStatus(tx, existing, actorId, "cancelled", "cancelled"), changed: true };
    });
  }

  static async disputeExpense(expenseId: string, actorId: string, reason?: string) {
    return db.transaction(async (tx) => {
      const existing = await lockExpense(tx, expenseId, actorId);
      if (existing.status === "disputed") return { expense: existing, changed: false };
      if (existing.status !== "active") {
        throw ApiError.conflict("Only an active expense can be disputed", "INVALID_STATUS");
      }
      return { expense: await setStatus(tx, existing, actorId, "disputed", "disputed", { reason }), changed: true };
    });
  }

  /** Puts a disputed expense back into the balances. Up to whoever raised the dispute, or an admin. */
  static async resolveDispute(expenseId: string, actorId: string, note?: string) {
    return db.transaction(async (tx) => {
      const existing = await lockExpense(tx, expenseId, actorId);
      if (existing.status !== "disputed") {
        throw ApiError.conflict("This expense is not disputed", "INVALID_STATUS");
      }
      const [dispute] = await tx
        .select({ actorId: expenseEvents.actorId })
        .from(expenseEvents)
        .where(and(eq(expenseEvents.expenseId, expenseId), eq(expenseEvents.type, "disputed")))
        .orderBy(desc(expenseEvents.createdAt))
        .limit(1);
      const role = await roleIn(tx, existing.householdId, actorId);
      if (dispute?.actorId !== actorId && role !== "admin") {
        throw ApiError.forbidden(
          "Only the person who raised the dispute or an admin can resolve it",
          "CANNOT_RESOLVE"
        );
      }
      return {
        expense: await setStatus(tx, existing, actorId, "active", "resolved", { note }),
        disputedBy: dispute?.actorId,
      };
    });
  }

  static async addComment(expenseId: string, authorId: string, body: string) {
    const [visible] = await db
      .select({ expense: expenses })
      .from(expenses)
      .innerJoin(memberships, visibleTo(authorId, expenses.householdId))
      .where(and(eq(expenses.id, expenseId), isNull(expenses.deletedAt)));
    if (!visible) throw ApiError.notFound("Expense not found");

    const [comment] = await db.insert(expenseComments).values({ expenseId, authorId, body }).returning();
    return { comment, expense: visible.expense };
  }
}

/** Adds the shares the viewer may see to each expense, with a single extra query. */
export async function withShares<T extends { id: string; payerId: string; createdBy: string }>(
  ex: Executor,
  rows: T[],
  viewerId: string
) {
  if (rows.length === 0) return [];
  const shares = await ex
    .select({
      expenseId: expenseShares.expenseId,
      userId: expenseShares.userId,
      shareMinor: expenseShares.shareMinor,
    })
    .from(expenseShares)
    .where(inArray(expenseShares.expenseId, rows.map((r) => r.id)));
  const byExpense = new Map<string, CalculatedShare[]>(rows.map((r) => [r.id, []]));
  for (const { expenseId, ...share } of shares) byExpense.get(expenseId)!.push(share);
  return rows.map((r) => presentExpense({ ...r, shares: byExpense.get(r.id)! }, viewerId));
}
