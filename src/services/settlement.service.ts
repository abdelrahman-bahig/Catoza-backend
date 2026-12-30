import { and, desc, eq, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, inTx, settlements, Tx, users } from "../db/index.js";
import { ApiError } from "../errors.js";
import { assertMembers, recordChange, resolveCurrency } from "../lib/access.js";
import { settlementVisibleTo } from "../lib/privacy.js";
import { Page } from "../schemas.js";

/** Moves a pending settlement to its final status. Repeating the same decision changes nothing, and `changed` says so. */
async function decide(
  settlementId: string,
  actorId: string,
  status: "confirmed" | "rejected",
  outerTx?: Tx
) {
  return inTx(outerTx, async (tx) => {
    // Being a party is enough: someone who moved out can still confirm a repayment.
    const [existing] = await tx
      .select()
      .from(settlements)
      .where(
        and(
          eq(settlements.id, settlementId),
          or(eq(settlements.fromUser, actorId), eq(settlements.toUser, actorId))
        )
      )
      .for("update");
    if (!existing) throw ApiError.notFound("Settlement not found");

    // Money Rule: Only the recipient can confirm the receipt of a settlement!
    if (status === "confirmed" && existing.toUser !== actorId) {
      throw ApiError.forbidden("Only the recipient of a payment can confirm its receipt", "NOT_RECIPIENT");
    }
    if (existing.status === status) return { settlement: existing, changed: false };
    if (existing.status !== "pending") {
      throw ApiError.conflict(`This settlement is already ${existing.status}`, "SETTLEMENT_FINAL");
    }

    const now = new Date();
    const [updated] = await tx
      .update(settlements)
      .set({
        status,
        version: existing.version + 1,
        updatedAt: now,
        ...(status === "confirmed" && { confirmedBy: actorId, confirmedAt: now }),
      })
      .where(eq(settlements.id, settlementId))
      .returning();
    await recordChange(tx, "settlement", updated);
    return { settlement: updated, changed: true };
  });
}

export class SettlementService {
  static async createSettlement(
    input: {
      id?: string;
      householdId: string;
      fromUser: string;
      toUser: string;
      amountMinor: bigint;
      currency?: string | null;
      method?: string | null;
      createdBy: string;
    },
    outerTx?: Tx
  ) {
    if (input.fromUser === input.toUser) {
      throw ApiError.badRequest("Cannot settle with yourself", "SELF_SETTLEMENT");
    }

    return inTx(outerTx, async (tx) => {
      const currency = await resolveCurrency(tx, input.householdId, input.currency);
      // Debts outlive memberships, so former members can still pay and be paid.
      await assertMembers(tx, input.householdId, [input.fromUser, input.toUser], { includeLeft: true });

      const [settlement] = await tx
        .insert(settlements)
        .values({ ...input, currency, status: "pending" })
        .onConflictDoNothing()
        .returning();
      if (!settlement) {
        const [existing] = await tx
          .select()
          .from(settlements)
          .where(
            and(
              eq(settlements.id, input.id!),
              eq(settlements.householdId, input.householdId),
              eq(settlements.createdBy, input.createdBy)
            )
          );
        if (!existing) throw ApiError.conflict("This id is already in use", "ID_TAKEN");
        return existing;
      }
      await recordChange(tx, "settlement", settlement);
      return settlement;
    });
  }

  /** Says how a payment was made. It doesn't affect any balance, so it can be set at any time. */
  static async setMethod(settlementId: string, actorId: string, method: string) {
    return db.transaction(async (tx) => {
      const [updated] = await tx
        .update(settlements)
        .set({ method, version: sql`${settlements.version} + 1`, updatedAt: new Date() })
        .where(and(eq(settlements.id, settlementId), eq(settlements.createdBy, actorId)))
        .returning();
      if (!updated) throw ApiError.notFound("Settlement not found");
      await recordChange(tx, "settlement", updated);
      return updated;
    });
  }

  static confirmSettlement(settlementId: string, actorId: string, tx?: Tx) {
    return decide(settlementId, actorId, "confirmed", tx);
  }

  static rejectSettlement(settlementId: string, actorId: string, tx?: Tx) {
    return decide(settlementId, actorId, "rejected", tx);
  }

  static async listSettlements(householdId: string, viewerId: string, page: Page) {
    const recipient = alias(users, "recipient");
    return db
      .select({
        id: settlements.id,
        householdId: settlements.householdId,
        amountMinor: settlements.amountMinor,
        currency: settlements.currency,
        status: settlements.status,
        method: settlements.method,
        createdAt: settlements.createdAt,
        confirmedAt: settlements.confirmedAt,
        version: settlements.version,
        fromUserId: settlements.fromUser,
        fromUserName: users.displayName,
        toUserId: settlements.toUser,
        toUserName: recipient.displayName,
      })
      .from(settlements)
      .innerJoin(users, eq(settlements.fromUser, users.id))
      .innerJoin(recipient, eq(settlements.toUser, recipient.id))
      .where(and(eq(settlements.householdId, householdId), settlementVisibleTo(viewerId)))
      .orderBy(desc(settlements.createdAt), desc(settlements.id))
      .limit(page.limit)
      .offset(page.offset);
  }
}
