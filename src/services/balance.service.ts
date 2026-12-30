import { eq, sql } from "drizzle-orm";
import { db, memberships, users } from "../db/index.js";
import { balancesFromTotals, suggestSettlements, UserTotals } from "../domain/index.js";

type TotalsRow = { user_id: string; paid: string; owed: string; sent: string; received: string };

export class BalanceService {
  /** The viewer's own balance, and only the suggested transfers they would send or receive. */
  static async getBalances(householdId: string, viewerId: string) {
    const [members, totals] = await Promise.all([
      db
        .select({
          userId: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          instapayLink: users.instapayLink,
          instapayUsername: users.instapayUsername,
          vodafoneNumber: users.vodafoneNumber,
          status: memberships.status,
        })
        .from(memberships)
        .innerJoin(users, eq(memberships.userId, users.id))
        .where(eq(memberships.householdId, householdId)),
      // One statement, so every figure comes from the same moment.
      db.execute<TotalsRow>(sql`
        WITH active AS (
          SELECT id, payer_id, amount_minor FROM expenses
          WHERE household_id = ${householdId} AND status = 'active' AND deleted_at IS NULL
        ), confirmed AS (
          SELECT from_user, to_user, amount_minor FROM settlements
          WHERE household_id = ${householdId} AND status = 'confirmed'
        ), entries (user_id, paid, owed, sent, received) AS (
          SELECT payer_id, amount_minor, 0, 0, 0 FROM active
          UNION ALL
          SELECT s.user_id, 0, s.share_minor, 0, 0 FROM expense_shares s JOIN active a ON a.id = s.expense_id
          UNION ALL
          SELECT from_user, 0, 0, amount_minor, 0 FROM confirmed
          UNION ALL
          SELECT to_user, 0, 0, 0, amount_minor FROM confirmed
        )
        SELECT user_id, sum(paid)::text AS paid, sum(owed)::text AS owed,
               sum(sent)::text AS sent, sum(received)::text AS received
        FROM entries GROUP BY user_id`),
    ]);

    const balances = balancesFromTotals(
      members.map((m) => m.userId),
      totals.rows.map(
        (r): UserTotals => ({
          userId: r.user_id,
          paidMinor: BigInt(r.paid),
          owedSharesMinor: BigInt(r.owed),
          settlementsSentMinor: BigInt(r.sent),
          settlementsReceivedMinor: BigInt(r.received),
        })
      )
    );
    const memberById = new Map(members.map((m) => [m.userId, m]));

    return {
      balances: [...balances.values()].filter((b) => b.userId === viewerId).map((b) => ({
        ...b,
        user: memberById.get(b.userId) ?? { userId: b.userId, displayName: "Unknown", avatarUrl: null },
      })),
      suggestions: suggestSettlements(balances)
        .filter((s) => s.fromUser === viewerId || s.toUser === viewerId)
        .map((s) => {
        const to = memberById.get(s.toUser);
        return {
          fromUser: s.fromUser,
          fromUserName: memberById.get(s.fromUser)?.displayName ?? "Unknown",
          toUser: s.toUser,
          toUserName: to?.displayName ?? "Unknown",
          amountMinor: s.amountMinor,
          toInstapayLink: to?.instapayLink ?? null,
          toInstapayUsername: to?.instapayUsername ?? null,
          toVodafoneNumber: to?.vodafoneNumber ?? null,
        };
      }),
    };
  }
}
