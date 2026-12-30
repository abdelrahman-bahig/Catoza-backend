import crypto from "crypto";
import { expect, it } from "vitest";
import { computeHouseholdBalances } from "../../src/domain/index.js";
import { api, describeApi, expenseInput, netBalances, newExpense, newHousehold, query } from "./helpers.js";

describeApi("expenses", () => {
  it("creates, reads and lists an expense with money as strings", async () => {
    const h = await newHousehold();
    const created = await newExpense(h);
    expect(created).toMatchObject({ amountMinor: "1001", currency: "EGP", version: 1, status: "active" });
    expect(created.shares.map((s: any) => s.shareMinor).sort()).toEqual(["500", "501"]);

    const detail = await api("GET", `/expenses/${created.id}`, h.bob.token);
    expect(detail.body.events[0].type).toBe("created");
    const list = await api("GET", `/households/${h.id}/expenses?limit=100000`, h.bob.token);
    expect(list.body[0]).toMatchObject({ id: created.id, amountMinor: "1001" });
    expect(list.body[0].shares).toMatchObject([{ userId: h.bob.id }]);
  });

  it("answers bad input with 400, not 500", async () => {
    const h = await newHousehold();
    const bad: Record<string, unknown>[] = [
      { amountMinor: "abc" }, { amountMinor: 1.5 }, { amountMinor: 0 }, { amountMinor: "-5" }, { currency: "USD" },
      { splitMethod: "exact", participants: [{ userId: h.alice.id, exactMinor: 1 }] },
      { splitMethod: "percentage", participants: [{ userId: h.alice.id, percentage: 40 }] },
      { participants: [{ userId: h.alice.id }, { userId: h.alice.id }] },
    ];
    for (const extra of bad) {
      const res = await api("POST", `/households/${h.id}/expenses`, h.alice.token, expenseInput(h, extra));
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    expect((await api("GET", "/expenses/not-a-uuid", h.alice.token)).status).toBe(400);
    expect((await api("GET", `/households/${h.id}/expenses?limit=x`, h.alice.token)).status).toBe(400);
  });

  it("creates once per Idempotency-Key, even with simultaneous retries", async () => {
    const h = await newHousehold();
    const headers = { "idempotency-key": crypto.randomUUID() };
    const send = (extra = {}) =>
      api("POST", `/households/${h.id}/expenses`, h.alice.token, expenseInput(h, extra), headers);
    const results = await Promise.all([send(), send(), send(), send()]);
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect((await send({ title: "different" })).status).toBe(409);
  });

  it("accepts one of several simultaneous edits", async () => {
    const h = await newHousehold();
    const { id } = await newExpense(h);
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((i) => api("PATCH", `/expenses/${id}`, h.alice.token, { title: `t${i}`, baseVersion: 1 }))
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
  });

  it("re-splits percentages and fractional weights when only the amount changes", async () => {
    const h = await newHousehold();
    const cases = [
      { splitMethod: "percentage", participants: [{ userId: h.alice.id, percentage: 75 }, { userId: h.bob.id, percentage: 25 }] },
      { splitMethod: "shares", participants: [{ userId: h.alice.id, shares: 1.5 }, { userId: h.bob.id, shares: 0.5 }] },
    ];
    for (const split of cases) {
      const { id } = await newExpense(h, { ...split, amountMinor: 1000 });
      const res = await api("PATCH", `/expenses/${id}`, h.alice.token, { amountMinor: 2000, baseVersion: 1 });
      const shares = Object.fromEntries(res.body.shares.map((s: any) => [s.userId, s.shareMinor]));
      expect(shares).toEqual({ [h.alice.id]: "1500", [h.bob.id]: "500" });
    }
    const exact = await newExpense(h, {
      amountMinor: 10, splitMethod: "exact", participants: [{ userId: h.alice.id, exactMinor: 10 }],
    });
    const res = await api("PATCH", `/expenses/${exact.id}`, h.alice.token, { amountMinor: 20, baseVersion: 1 });
    expect(res.body.code).toBe("PARTICIPANTS_REQUIRED");
  });

  it("takes disputed and cancelled expenses out of the balances", async () => {
    const h = await newHousehold();
    const { id } = await newExpense(h, { amountMinor: 1000 });
    const post = (action: string, token: string) => api("POST", `/expenses/${id}/${action}`, token, {});
    expect((await netBalances(h))[h.alice.id]).toBe("500");
    await post("dispute", h.bob.token);
    expect((await netBalances(h))[h.alice.id]).toBe("0");
    expect((await post("resolve", h.bob.token)).body.status).toBe("active");
    expect((await netBalances(h))[h.alice.id]).toBe("500");
    await post("cancel", h.alice.token);
    expect((await netBalances(h))[h.alice.id]).toBe("0");
    expect((await post("dispute", h.bob.token)).status).toBe(409);
    expect((await api("PATCH", `/expenses/${id}`, h.alice.token, { title: "x", baseVersion: 4 })).status).toBe(409);
  });
});

describeApi("settlements and balances", () => {
  it("counts a settlement only once the recipient confirms, and then for good", async () => {
    const h = await newHousehold();
    await newExpense(h, { amountMinor: 1000 });
    const created = await api("POST", `/households/${h.id}/settlements`, h.bob.token, {
      fromUser: h.bob.id, toUser: h.alice.id, amountMinor: "500",
    });
    expect(created.body).toMatchObject({ status: "pending", amountMinor: "500" });
    const act = (action: string, token: string) => api("POST", `/settlements/${created.body.id}/${action}`, token);

    expect((await act("confirm", h.bob.token)).status).toBe(403);
    expect((await netBalances(h))[h.bob.id]).toBe("-500");
    const confirmed = await Promise.all([act("confirm", h.alice.token), act("confirm", h.alice.token)]);
    expect(confirmed.map((r) => r.body.version)).toEqual([2, 2]);
    expect((await netBalances(h))[h.bob.id]).toBe("0");
    expect((await act("reject", h.bob.token)).body.code).toBe("SETTLEMENT_FINAL");
  });

  it("agrees with the reference calculation on a mixed ledger", async () => {
    const h = await newHousehold();
    for (let i = 1; i <= 12; i++) {
      await newExpense(h, { amountMinor: i * 137, payerId: i % 3 ? h.alice.id : h.bob.id });
    }
    const rows = await query("SELECT * FROM expenses WHERE household_id = $1", [h.id]);
    const shares = await query(
      "SELECT s.* FROM expense_shares s JOIN expenses e ON e.id = s.expense_id WHERE e.household_id = $1", [h.id]
    );
    const expected = computeHouseholdBalances(
      [h.alice.id, h.bob.id],
      rows.map((e) => ({
        id: e.id, householdId: h.id, payerId: e.payer_id, amountMinor: BigInt(e.amount_minor), status: e.status,
        shares: shares
          .filter((s) => s.expense_id === e.id)
          .map((s) => ({ userId: s.user_id, shareMinor: BigInt(s.share_minor) })),
      })),
      []
    );
    const actual = await netBalances(h);
    for (const [userId, b] of expected) expect(actual[userId]).toBe(b.netBalanceMinor.toString());
  });
});
