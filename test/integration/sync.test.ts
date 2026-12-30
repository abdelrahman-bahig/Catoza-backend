import crypto from "crypto";
import { expect, it } from "vitest";
import { pool } from "../../src/db/index.js";
import { InternalService } from "../../src/services/internal.service.js";
import { api, describeApi, expenseInput, Household, newExpense, newHousehold, newUser, query } from "./helpers.js";

const operation = (h: Household, op: Record<string, unknown>) => ({
  operationId: crypto.randomUUID(),
  householdId: h.id,
  entityId: crypto.randomUUID(),
  baseVersion: 0,
  payload: {},
  ...op,
});
const push = async (token: string, ...operations: unknown[]) =>
  (await api("POST", "/sync/push", token, { operations })).body.results;
const pull = async (token: string, cursor = "0") => (await api("GET", `/sync/pull?cursor=${cursor}`, token)).body;

describeApi("sync push", () => {
  it("applies every operation on every entity type", async () => {
    const h = await newHousehold();
    const [expense, settlement, note, item] = [0, 0, 0, 0].map(() => crypto.randomUUID());
    const results = await push(
      h.alice.token,
      operation(h, { entityType: "expense", entityId: expense, op: "create", payload: expenseInput(h, { notes: null }) }),
      operation(h, { entityType: "expense", entityId: expense, op: "update", baseVersion: 1, payload: { title: "New", amountMinor: 500 } }),
      operation(h, { entityType: "expense", entityId: expense, op: "delete", baseVersion: 2 }),
      operation(h, { entityType: "settlement", entityId: settlement, op: "create", payload: { fromUser: h.bob.id, toUser: h.alice.id, amountMinor: 5 } }),
      operation(h, { entityType: "settlement", entityId: settlement, op: "update", baseVersion: 1, payload: { status: "confirmed" } }),
      operation(h, { entityType: "note", entityId: note, op: "create", payload: { body: "a" } }),
      operation(h, { entityType: "note", entityId: note, op: "update", baseVersion: 1, payload: { body: "b" } }),
      operation(h, { entityType: "note", entityId: note, op: "delete", baseVersion: 2 }),
      operation(h, { entityType: "shopping_item", entityId: item, op: "create", payload: { name: "milk" } }),
      operation(h, { entityType: "shopping_item", entityId: item, op: "update", baseVersion: 1, payload: { name: "bread" } }),
      operation(h, { entityType: "shopping_item", entityId: item, op: "delete", baseVersion: 2 })
    );
    expect(results.filter((r: any) => r.status !== "applied")).toEqual([]);
    expect(results[1].serverEntity).toMatchObject({ title: "New", amountMinor: "500", version: 2 });

    expect((await query("SELECT status FROM expenses WHERE id = $1", [expense]))[0].status).toBe("cancelled");
    expect((await query("SELECT status FROM settlements WHERE id = $1", [settlement]))[0].status).toBe("confirmed");
    expect((await query("SELECT body, deleted_at FROM notes WHERE id = $1", [note]))[0]).toMatchObject({ body: "b", deleted_at: expect.any(Date) });
    expect((await query("SELECT name, deleted_at FROM shopping_items WHERE id = $1", [item]))[0]).toMatchObject({ name: "bread", deleted_at: expect.any(Date) });
  });

  it("replays, rejects reused ids and reports conflicts", async () => {
    const h = await newHousehold();
    const create = operation(h, { entityType: "expense", op: "create", payload: expenseInput(h) });
    expect((await push(h.alice.token, create))[0].status).toBe("applied");
    expect((await push(h.alice.token, create))[0]).toMatchObject({ status: "duplicate", version: 1 });
    expect((await push(h.alice.token, { ...create, payload: { title: "x" } }))[0].code).toBe("IDEMPOTENCY_KEY_REUSED");

    const stale = operation(h, { entityType: "expense", op: "update", entityId: create.entityId, baseVersion: 9, payload: { title: "x" } });
    const good = operation(h, { entityType: "shopping_item", op: "create", payload: { name: "eggs" } });
    const [conflict, applied] = await push(h.alice.token, stale, good);
    expect(conflict).toMatchObject({ status: "conflict", version: 1, serverEntity: { amountMinor: "1001" } });
    expect(applied.status).toBe("applied");
    // A conflict isn't remembered, so the same operation can be rebased and sent again.
    expect((await push(h.alice.token, { ...stale, baseVersion: 1 }))[0].status).toBe("applied");
  });

  it("lets buying an item win over a stale version", async () => {
    const h = await newHousehold();
    const item = (await api("POST", `/households/${h.id}/shopping`, h.alice.token, { name: "milk" })).body;
    await api("PATCH", `/shopping/${item.id}`, h.alice.token, { name: "oat milk" });
    const base = { entityType: "shopping_item", entityId: item.id, op: "update", baseVersion: 1 };
    const [rename, buy] = await push(
      h.bob.token,
      operation(h, { ...base, payload: { name: "soy milk" } }),
      operation(h, { ...base, payload: { isBought: true } })
    );
    expect(rename.status).toBe("conflict");
    expect(buy.serverEntity).toMatchObject({ name: "oat milk", boughtBy: h.bob.id });
  });
});

describeApi("sync pull", () => {
  it("returns current data and deletions from the cursor on", async () => {
    const h = await newHousehold();
    const expense = await newExpense(h);
    const note = (await api("POST", `/households/${h.id}/notes`, h.alice.token, { body: "n" })).body;
    await expect.poll(async () => JSON.stringify(await pull(h.alice.token))).toContain(note.id);
    const first = await pull(h.alice.token);
    const found = first.changes.find((c: any) => c.entityId === expense.id);
    expect(found).toMatchObject({ op: "upsert", data: { amountMinor: "1001" } });
    expect(found.data.shares).toHaveLength(2);
    expect(first.householdIds).toEqual([h.id]);

    await api("DELETE", `/notes/${note.id}`, h.alice.token);
    await expect.poll(async () => (await pull(h.alice.token, first.nextCursor)).changes.length).toBe(1);
    const second = await pull(h.alice.token, first.nextCursor);
    expect(second.changes).toMatchObject([{ entityId: note.id, op: "delete", data: null }]);
    expect((await pull(h.alice.token, second.nextCursor)).changes).toEqual([]);
    expect((await api("GET", "/sync/pull?cursor=abc", h.alice.token)).status).toBe(400);
  });

  it("does not skip a change that commits after a later one", async () => {
    const h = await newHousehold();
    await expect.poll(async () => (await pull(h.alice.token)).changes.length).toBe(3); // setup is visible
    const start = (await pull(h.alice.token)).nextCursor;
    const slow = await pool.connect();
    try {
      await slow.query("BEGIN");
      const slowId = crypto.randomUUID();
      await slow.query("INSERT INTO shopping_items (id, household_id, name, added_by) VALUES ($1, $2, 'slow', $3)", [slowId, h.id, h.alice.id]);
      await slow.query("INSERT INTO change_log (household_id, entity_type, entity_id, op, version) VALUES ($1, 'shopping_item', $2, 'upsert', 1)", [h.id, slowId]);
      const fast = (await api("POST", `/households/${h.id}/shopping`, h.alice.token, { name: "fast" })).body;

      const during = await pull(h.alice.token, start);
      await slow.query("COMMIT");
      // Other test files may hold transactions open for a moment, which also delays visibility.
      await expect
        .poll(async () => {
          const after = await pull(h.alice.token, during.nextCursor);
          return [...during.changes, ...after.changes].map((c: any) => c.entityId).sort();
        })
        .toEqual([slowId, fast.id].sort());
    } finally {
      slow.release();
    }
  });

  it("asks for a resync after joining a household, and the snapshot settles it", async () => {
    const h = await newHousehold();
    const expense = await newExpense(h);
    const carol = await newUser("carol");
    await api("POST", "/households", carol.token, { name: "Own" });
    await expect.poll(async () => (await pull(carol.token)).changes.length).toBe(2);
    const { nextCursor } = await pull(carol.token);
    await api("POST", "/households/join", carol.token, { inviteCode: h.inviteCode });
    await expect.poll(async () => (await pull(carol.token, nextCursor)).resyncRequired).toBe(true);

    const snapshot = (await api("GET", `/sync/snapshot/${h.id}`, carol.token)).body;
    expect(snapshot.expenses.map((e: any) => e.id)).toEqual([expense.id]);
    expect(snapshot.members).toHaveLength(3);
    expect((await pull(carol.token, snapshot.cursor)).resyncRequired).toBe(false);
  });

  it("asks for a resync when the cursor is older than the pruned log", async () => {
    const h = await newHousehold();
    await expect.poll(async () => (await pull(h.alice.token)).changes.length).toBe(3);
    const cursor = (await pull(h.alice.token)).nextCursor;
    const [old] = await query(
      `INSERT INTO change_log (household_id, entity_type, entity_id, op, version, created_at)
       VALUES ($1, 'note', gen_random_uuid(), 'upsert', 1, now() - interval '100 days') RETURNING seq`,
      [crypto.randomUUID()]
    );
    expect((await InternalService.runDailySweep()).changeLogPruned).toBeGreaterThan(0);
    expect((await pull(h.alice.token, cursor)).resyncRequired).toBe(true);
    const snapshot = (await api("GET", `/sync/snapshot/${h.id}`, h.alice.token)).body;
    expect(BigInt(snapshot.cursor) >= BigInt(old.seq)).toBe(true);
    expect((await pull(h.alice.token, snapshot.cursor)).resyncRequired).toBe(false);
  });
});
