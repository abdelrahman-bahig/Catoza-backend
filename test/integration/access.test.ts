import crypto from "crypto";
import { beforeAll, expect, it } from "vitest";
import { api, describeApi, expenseInput, Household, newExpense, newHousehold, newUser, query, User } from "./helpers.js";

describeApi("access control", () => {
  let h: Household;
  let outsider: User & { householdId: string };
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    h = await newHousehold();
    const user = await newUser("outsider");
    const own = await api("POST", "/households", user.token, { name: "Other" });
    outsider = { ...user, householdId: own.body.household.id };

    const post = async (path: string, body: unknown) =>
      (await api("POST", `/households/${h.id}${path}`, h.alice.token, body)).body;
    ids.expense = (await newExpense(h)).id;
    ids.settlement = (await post("/settlements", { fromUser: h.bob.id, toUser: h.alice.id, amountMinor: 5 })).id;
    ids.note = (await post("/notes", { body: "hello" })).id;
    ids.item = (await post("/shopping", { name: "milk" })).id;
    const poll = await post("/polls", { question: "?", options: ["a", "b"] });
    ids.poll = poll.id;
    ids.option = poll.options[0].id;
    const chore = await post("/chores", { title: "bins", rotationUserIds: [h.alice.id] });
    ids.assignment = (await query("SELECT id FROM chore_assignments WHERE chore_id = $1", [chore.id]))[0].id;
    ids.recurring = (
      await post("/recurring", { ...expenseInput(h), rrule: "FREQ=MONTHLY", startsOn: "2099-01-01" })
    ).id;
  });

  it("hides every entity route from people outside the household", async () => {
    const routes: [string, string, unknown?][] = [
      ["GET", `/expenses/${ids.expense}`],
      ["GET", `/expenses/${ids.expense}/receipt`],
      ["PATCH", `/expenses/${ids.expense}`, { title: "x", baseVersion: 1 }],
      ["POST", `/expenses/${ids.expense}/cancel`],
      ["POST", `/expenses/${ids.expense}/dispute`, {}],
      ["POST", `/expenses/${ids.expense}/resolve`, {}],
      ["POST", `/expenses/${ids.expense}/comments`, { body: "x" }],
      ["POST", `/settlements/${ids.settlement}/confirm`],
      ["POST", `/settlements/${ids.settlement}/reject`],
      ["PATCH", `/notes/${ids.note}`, { body: "x" }],
      ["POST", `/notes/${ids.note}/read`],
      ["DELETE", `/notes/${ids.note}`],
      ["PATCH", `/chores/assignments/${ids.assignment}`, { status: "completed" }],
      ["PATCH", `/shopping/${ids.item}`, { name: "x" }],
      ["DELETE", `/shopping/${ids.item}`],
      ["POST", `/polls/${ids.poll}/vote`, { pollOptionId: ids.option }],
      ["POST", `/polls/${ids.poll}/close`],
      ["PATCH", `/recurring/${ids.recurring}`, { title: "x" }],
      ["DELETE", `/recurring/${ids.recurring}`],
      ["PATCH", `/households/memberships/${h.bob.membershipId}`, { status: "left" }],
    ];
    for (const [method, path, body] of routes) {
      const res = await api(method, path, outsider.token, body);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    const [expense] = await query("SELECT status, version FROM expenses WHERE id = $1", [ids.expense]);
    expect(expense).toEqual({ status: "active", version: 1 });
  });

  it("refuses every household route to people outside it", async () => {
    const paths = [
      "/members", "/expenses", "/balances", "/balances/suggestions", "/settlements", "/notes", "/chores",
      "/chores/assignments", "/shopping", "/polls", "/away-periods", "/recurring",
    ].map((p) => `/households/${h.id}${p}`);
    for (const path of [...paths, `/sync/snapshot/${h.id}`]) {
      expect((await api("GET", path, outsider.token)).status, path).toBe(403);
      expect((await api("GET", path)).status, path).toBe(401);
    }
  });

  it("does not let sync reach another household's entities", async () => {
    const targets = { expense: ids.expense, settlement: ids.settlement, note: ids.note, shopping_item: ids.item };
    for (const [entityType, entityId] of Object.entries(targets)) {
      for (const householdId of [h.id, outsider.householdId]) {
        for (const op of ["update", "delete"]) {
          const { body } = await api("POST", "/sync/push", outsider.token, {
            operations: [
              {
                operationId: crypto.randomUUID(), householdId, entityType, entityId, op, baseVersion: 1,
                payload: { title: "HACKED", body: "HACKED", name: "HACKED", status: "rejected" },
              },
            ],
          });
          expect(body.results[0].status, `${entityType} ${op}`).toBe("rejected");
          expect(body.results[0].serverEntity).toBeUndefined();
        }
      }
    }
  });

  it("only involves household members in expenses", async () => {
    for (const extra of [
      { payerId: outsider.id },
      { participants: [{ userId: h.alice.id }, { userId: outsider.id }] },
    ]) {
      const res = await api("POST", `/households/${h.id}/expenses`, h.alice.token, expenseInput(h, extra));
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("NOT_HOUSEHOLD_MEMBERS");
    }
  });

  it("keeps private notes private, including from sync", async () => {
    const note = await api("POST", `/households/${h.id}/notes`, h.alice.token, { body: "secret", visibility: "private" });
    expect((await api("DELETE", `/notes/${note.body.id}`, h.bob.token)).status).toBe(404);
    const feed = async (token: string) => JSON.stringify((await api("GET", "/sync/pull", token)).body);
    // Wait until the change is out for its author; only then does its absence for others mean anything.
    await expect.poll(() => feed(h.alice.token)).toContain(note.body.id);
    expect(await feed(h.bob.token)).not.toContain(note.body.id);
    const snapshot = await api("GET", `/sync/snapshot/${h.id}`, h.bob.token);
    expect(JSON.stringify(snapshot.body)).not.toContain(note.body.id);
  });
});

describeApi("membership rules", () => {
  it("lets members manage themselves and only admins manage others", async () => {
    const h = await newHousehold();
    const patch = (id: string, token: string, body: unknown) =>
      api("PATCH", `/households/memberships/${id}`, token, body);

    expect((await patch(h.bob.membershipId, h.bob.token, { role: "admin" })).status).toBe(403);
    expect((await patch(h.alice.membershipId, h.bob.token, { status: "left" })).status).toBe(403);
    expect((await patch(h.bob.membershipId, h.bob.token, { status: "away" })).body.status).toBe("away");
    expect((await patch(h.alice.membershipId, h.alice.token, { status: "left" })).body.code).toBe("LAST_ADMIN");

    expect((await patch(h.bob.membershipId, h.alice.token, { status: "left" })).status).toBe(200);
    expect((await patch(h.bob.membershipId, h.bob.token, { status: "active" })).status).toBe(404);
    // The code they joined with no longer works.
    const again = await api("POST", "/households/join", h.bob.token, { inviteCode: h.inviteCode });
    expect(again.body.code).toBe("INVALID_INVITE_CODE");

    const invite = await api("POST", `/households/${h.id}/invite-code`, h.alice.token);
    const rejoined = await api("POST", "/households/join", h.bob.token, { inviteCode: invite.body.inviteCode });
    expect(rejoined.body.membership).toMatchObject({ role: "member", status: "active" });
  });

  it("never leaves a household without an admin when two leave at once", async () => {
    const h = await newHousehold();
    await api("PATCH", `/households/memberships/${h.bob.membershipId}`, h.alice.token, { role: "admin" });
    const carol = await newUser("carol");
    await api("POST", "/households/join", carol.token, { inviteCode: h.inviteCode });
    const results = await Promise.all(
      [h.alice, h.bob].map((u) =>
        api("PATCH", `/households/memberships/${u.membershipId}`, u.token, { status: "left" })
      )
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("never returns the invite code hash", async () => {
    const h = await newHousehold();
    const bodies = await Promise.all([
      api("GET", "/households/my", h.alice.token),
      api("GET", "/sync/pull", h.alice.token),
      api("GET", `/sync/snapshot/${h.id}`, h.alice.token),
    ]);
    expect(JSON.stringify(bodies.map((b) => b.body))).not.toContain("inviteCodeHash");
  });
});
