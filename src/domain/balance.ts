import { ExpenseRecord, SettlementRecord, UserBalance, UserTotals } from "./types.js";

const emptyTotals = (userId: string): UserTotals => ({
  userId,
  paidMinor: 0n,
  owedSharesMinor: 0n,
  settlementsSentMinor: 0n,
  settlementsReceivedMinor: 0n,
});

/**
 * Turns per-user totals into net balances.
 *
 *   netBalance = paid - owed_shares + settlements_sent - settlements_received
 *
 * Positive means the user is owed money, negative means they owe it. Throws unless the
 * balances sum to exactly zero. Members without any activity are included with zeros.
 */
export function balancesFromTotals(
  memberIds: string[],
  totals: Iterable<UserTotals>
): Map<string, UserBalance> {
  const byUser = new Map(memberIds.map((id) => [id, emptyTotals(id)]));
  for (const t of totals) byUser.set(t.userId, t);

  const balances = new Map<string, UserBalance>();
  let totalNet = 0n;
  for (const [userId, t] of byUser) {
    const netBalanceMinor =
      t.paidMinor - t.owedSharesMinor + t.settlementsSentMinor - t.settlementsReceivedMinor;
    totalNet += netBalanceMinor;
    balances.set(userId, { ...t, netBalanceMinor });
  }

  if (totalNet !== 0n) {
    throw new Error(
      `Ledger invariant violated: sum of all balances (${totalNet}) does not equal 0`
    );
  }
  return balances;
}

/**
 * Reference implementation over individual records. The API sums in SQL (see BalanceService);
 * tests check that both agree. Only active expenses and confirmed settlements count.
 */
export function computeHouseholdBalances(
  memberIds: string[],
  expenses: ExpenseRecord[],
  settlements: SettlementRecord[]
): Map<string, UserBalance> {
  const totals = new Map<string, UserTotals>();
  const totalsFor = (userId: string) => {
    let t = totals.get(userId);
    if (!t) totals.set(userId, (t = emptyTotals(userId)));
    return t;
  };

  for (const expense of expenses) {
    if (expense.status !== "active") continue;
    totalsFor(expense.payerId).paidMinor += expense.amountMinor;
    for (const share of expense.shares) {
      totalsFor(share.userId).owedSharesMinor += share.shareMinor;
    }
  }
  for (const settlement of settlements) {
    if (settlement.status !== "confirmed") continue;
    totalsFor(settlement.fromUser).settlementsSentMinor += settlement.amountMinor;
    totalsFor(settlement.toUser).settlementsReceivedMinor += settlement.amountMinor;
  }

  return balancesFromTotals(memberIds, totals.values());
}
