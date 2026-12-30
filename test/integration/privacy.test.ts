import crypto from "crypto";
import { beforeAll, expect, it } from "vitest";
import { api, describeApi, Household, newExpense, newHousehold, newUser, query, User } from "./helpers.js";

/** Alice pays for all three, so bob and carol each owe her and must not see what the other owes. */
describeApi("privacy between flatmates", () => {
  let h: Household;
  let carol: User;
  let dave: User;
  let expense: any;
  const get = async (path: string, user: User) => (await api("GET", path, user.token)).body;
  const push = async (user: User, op: Record<string, unknown>) =>
    (await api("POST", "/sync/push", user.token, {
      operations: [{ operationId: crypto.randomUUID(), householdId: h.id, baseVersion: 0, payload: {}, ...op }],
    })).body.results[0];
  const split = (a: number, b: number, c: number) => ({
    amountMinor: a + b + c,
    splitMethod: "exact",
    participants: [
      { userId: h.alice.id, exactMinor: a }, { userId: h.bob.id, exactMinor: b }, { userId: carol.id, exactMinor: c },
    ],
  });
  const owners = (shares: any[]) => shares.map((s) => s.userId).sort();

  beforeAll(async () => {
    h = await newHousehold();
    [carol, dave] = await Promise.all([newUser("carol"), newUser("dave")]);
    for (const u of [carol, dave]) await api("POST", "/households/join", u.token, { inviteCode: h.inviteCode });
    expense = await newExpense(h, split(1000, 2111, 3222));
    const edited = await api("PATCH", `/expenses/${expense.id}`, h.alice.token, { ...split(1000, 2333, 3444), baseVersion: 1 });
    expect(edited.status).toBe(200);
  });

  it("shows the whole bill but only your own share, wherever expenses appear", async () => {
    const everywhere = async (user: User) => {
      let pulled: any;
      await expect
        .poll(async () => (pulled = (await get("/sync/pull", user)).changes.find((c: any) => c.entityId === expense.id)))
        .toBeTruthy();
      return [
        await get(`/expenses/${expense.id}`, user),
        (await get(`/households/${h.id}/expenses`, user))[0],
        (await get(`/sync/snapshot/${h.id}`, user)).expenses[0],
        pulled.data,
      ];
    };
    for (const view of await everywhere(h.bob)) {
      expect(view).toMatchObject({ amountMinor: "6777", splitHidden: true });
      expect(view.shares).toMatchObject([{ userId: h.bob.id, shareMinor: "2333" }]);
      // Nor in the history, for the split as created or as edited.
      expect(JSON.stringify(view)).not.toMatch(/3222|3444/);
    }
    for (const view of await everywhere(dave)) {
      expect(view).toMatchObject({ amountMinor: "6777", shares: [], splitHidden: true });
    }
    for (const view of await everywhere(h.alice)) {
      expect(view.splitHidden).toBe(false);
      expect(owners(view.shares)).toEqual([h.alice.id, h.bob.id, carol.id].sort());
    }
    const history = (await get(`/expenses/${expense.id}`, h.bob)).events;
    expect(history.map((e: any) => (e.diffJson.shares ?? e.diffJson.changes.shares).length)).toEqual([1, 1]);
  });

  it("shows only your own balance and the transfers you are part of", async () => {
    const path = `/households/${h.id}/balances`;
    const bob = await get(path, h.bob);
    expect(bob.balances).toMatchObject([{ userId: h.bob.id, netBalanceMinor: "-2333" }]);
    expect(bob.suggestions).toMatchObject([{ fromUser: h.bob.id, toUser: h.alice.id, amountMinor: "2333" }]);
    expect(await get(`${path}/suggestions`, h.bob)).toEqual(bob.suggestions);
    const alice = await get(path, h.alice);
    expect(alice.balances).toMatchObject([{ userId: h.alice.id, netBalanceMinor: "5777" }]);
    expect(alice.suggestions).toHaveLength(2);
    expect((await get(path, dave)).suggestions).toEqual([]);
  });

  it("shows payments only to the people involved, without hinting at others", async () => {
    const paid = await api("POST", `/households/${h.id}/settlements`, carol.token, {
      fromUser: carol.id, toUser: h.alice.id, amountMinor: 77,
    });
    const id = paid.body.id;
    const feed = async (u: User) => JSON.stringify(await get("/sync/pull", u));
    for (const u of [carol, h.alice]) {
      await expect.poll(() => feed(u)).toContain(id);
      expect(JSON.stringify(await get(`/sync/snapshot/${h.id}`, u))).toContain(id);
      expect(await get(`/households/${h.id}/settlements`, u)).toHaveLength(1);
    }
    expect(await feed(h.bob)).not.toContain(id);
    expect(JSON.stringify(await get(`/sync/snapshot/${h.id}`, h.bob))).not.toContain(id);
    expect(await get(`/households/${h.id}/settlements`, h.bob)).toEqual([]);
  });

  it("does not let someone replace, or take over, a split they can't see", async () => {
    const patch = (body: unknown) => api("PATCH", `/expenses/${expense.id}`, h.bob.token, body);
    for (const body of [
      { payerId: h.bob.id }, { splitMethod: "equal" }, { participants: [{ userId: h.bob.id, exactMinor: 6777 }] },
    ]) {
      const res = await patch({ ...body, baseVersion: 2 });
      expect([res.status, res.body.code], JSON.stringify(body)).toEqual([403, "SPLIT_HIDDEN"]);
    }
    const viaSync = await push(h.bob, {
      entityType: "expense", entityId: expense.id, op: "update", baseVersion: 2, payload: { payerId: h.bob.id },
    });
    expect(viaSync).toMatchObject({ status: "rejected", code: "SPLIT_HIDDEN" });

    // Other edits still work, including when unchanged fields are sent along.
    const renamed = await patch({ title: "Bills", payerId: h.alice.id, splitMethod: "exact", baseVersion: 2 });
    expect(renamed.body).toMatchObject({ title: "Bills", splitHidden: true, shares: [{ userId: h.bob.id }] });
    expect(await query("SELECT 1 FROM expense_shares WHERE expense_id = $1", [expense.id])).toHaveLength(3);
  });

  it("hides shares in sync results, also in ones stored before they were private", async () => {
    const op = {
      operationId: crypto.randomUUID(), entityType: "expense", entityId: expense.id, op: "update",
      baseVersion: 3, payload: { title: "Again" },
    };
    expect((await push(h.bob, op)).serverEntity.shares).toHaveLength(1);
    const full = JSON.stringify([{ userId: h.bob.id, shareMinor: "2333" }, { userId: carol.id, shareMinor: "3444" }]);
    await query("UPDATE sync_operations SET result_json = jsonb_set(result_json, '{shares}', $1::jsonb) WHERE operation_id = $2", [full, op.operationId]);
    const replay = await push(h.bob, op);
    expect(replay.status).toBe("duplicate");
    expect(owners(replay.serverEntity.shares)).toEqual([h.bob.id]);
  });

  it("lets whoever entered an expense for someone else correct its split", async () => {
    const entered = await newExpense(h, { ...split(10, 20, 30), payerId: h.bob.id });
    expect(entered).toMatchObject({ splitHidden: false });
    const res = await api("PATCH", `/expenses/${entered.id}`, h.alice.token, { ...split(20, 20, 20), baseVersion: 1 });
    expect(res.status).toBe(200);
    expect(res.body.shares).toHaveLength(3);
  });

  it("applies the same to recurring expenses, including version conflicts", async () => {
    const template = (await api("POST", `/households/${h.id}/recurring`, h.alice.token, {
      title: "Rent", payerId: h.alice.id, rrule: "FREQ=MONTHLY", startsOn: "2099-01-01", ...split(100, 200, 98765),
    })).body;
    expect(template.participants).toHaveLength(3);
    const patch = (body: unknown) => api("PATCH", `/recurring/${template.id}`, h.bob.token, body);
    const conflict = await patch({ title: "x", baseVersion: 9 });
    expect(conflict.status).toBe(409);
    const views = [
      (await get(`/households/${h.id}/recurring`, h.bob))[0],
      (await get(`/sync/snapshot/${h.id}`, h.bob)).recurringExpenses[0],
      conflict.body.details.serverEntity,
      (await patch({ title: "Rent!" })).body,
    ];
    for (const view of views) {
      expect(owners(view.participants)).toEqual([h.bob.id]);
      expect(view).toMatchObject({ amountMinor: "99065", splitHidden: true });
      expect(JSON.stringify(view)).not.toContain("98765");
    }
    expect((await patch({ payerId: h.bob.id })).body.code).toBe("SPLIT_HIDDEN");
  });
});
