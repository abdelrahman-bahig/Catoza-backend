import crypto from "crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HouseholdLifeService } from "../../src/services/household-life.service.js";
import { api, capturePushes, describeApi, Household, newExpense, newHousehold, newUser, query, User } from "./helpers.js";

describeApi("who is notified", () => {
  let h: Household;
  let carol: User;
  let pushes: Awaited<ReturnType<typeof capturePushes>>;

  beforeEach(async () => {
    h = await newHousehold();
    carol = await newUser("carol");
    await api("POST", "/households/join", carol.token, { inviteCode: h.inviteCode });
    pushes = await capturePushes({ alice: h.alice, bob: h.bob, carol });
  });
  afterEach(() => pushes.stop());

  const during = (act: () => Promise<unknown>) => pushes.during(act);
  const post = (user: User, path: string, body: unknown = {}) => async () => {
    const res = await api("POST", path, user.token, body);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    return res.body;
  };
  const sync = async (user: User, operation: Record<string, unknown>) => {
    const { body } = await api("POST", "/sync/push", user.token, {
      operations: [{ operationId: crypto.randomUUID(), householdId: h.id, baseVersion: 1, payload: {}, ...operation }],
    });
    return body.results[0].status;
  };
  const pay = async (by: User) => {
    let id = "";
    const sent = await during(async () => {
      const body = { fromUser: h.bob.id, toUser: h.alice.id, amountMinor: "25050" };
      id = (await post(by, `/households/${h.id}/settlements`, body)()).id;
    });
    return { id, sent };
  };

  it("asks only the recipient to confirm a payment", async () => {
    expect((await pay(h.bob)).sent).toEqual(["alice: Payment to confirm | bob paid you 250.50 EGP"]);
    expect((await pay(h.alice)).sent).toEqual([
      "bob: Payment recorded | alice recorded that you paid them 250.50 EGP",
    ]);
    const { id, sent } = await pay(carol);
    expect(sent).toEqual([
      "alice: Payment to confirm | bob paid you 250.50 EGP",
      "bob: Payment recorded | carol recorded that you paid alice 250.50 EGP",
    ]);
    expect(pushes.data()).toContainEqual({ type: "settlement", id, householdId: h.id });
  });

  it("says what happened to a payment, once", async () => {
    const first = (await pay(h.bob)).id;
    const confirm = post(h.alice, `/settlements/${first}/confirm`);
    expect(await during(confirm)).toEqual(["bob: Payment confirmed | alice confirmed your payment of 250.50 EGP"]);
    expect(await during(confirm)).toEqual([]);

    const second = (await pay(h.bob)).id;
    const reject = post(h.alice, `/settlements/${second}/reject`);
    expect(await during(reject)).toEqual(["bob: Payment rejected | alice rejected your payment of 250.50 EGP"]);
    expect(await during(reject)).toEqual([]);

    // The app does this through sync. A second tap is a new operation, not a retry.
    const third = (await pay(h.bob)).id;
    const withdraw = async () =>
      expect(
        await sync(h.bob, { entityType: "settlement", entityId: third, op: "update", payload: { status: "rejected" } })
      ).toBe("applied");
    expect(await during(withdraw)).toEqual(["alice: Payment withdrawn | bob withdrew the payment of 250.50 EGP"]);
    expect(await during(withdraw)).toEqual([]);
  });

  it("follows an expense through its life", async () => {
    let id = "";
    // Carol isn't part of it.
    expect(await during(async () => { id = (await newExpense(h)).id; })).toEqual([
      "bob: New expense | alice added Groceries, 10.01 EGP",
    ]);
    let baseVersion = 1;
    const edit = (changes: object) => async () => {
      const res = await api("PATCH", `/expenses/${id}`, h.alice.token, { ...changes, baseVersion: baseVersion++ });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.shares).toHaveLength(2);
    };
    expect(await during(edit({ title: "Food", notes: "eggs" }))).toEqual([]);
    expect(await during(edit({ amountMinor: "2000" }))).toEqual([
      "bob: Expense changed | alice changed Food, now 20 EGP",
    ]);
    // Bob is taken off it and carol is added. Both of their balances change.
    expect(await during(edit({ participants: [{ userId: h.alice.id }, { userId: carol.id }] }))).toEqual([
      "bob: Expense changed | alice changed Food, now 20 EGP",
      "carol: Expense changed | alice changed Food, now 20 EGP",
    ]);

    // Bob comments without being part of it, and then hears the replies.
    expect(await during(post(h.bob, `/expenses/${id}/comments`, { body: "secret" }))).toEqual([
      "alice: New comment | bob commented on Food",
      "carol: New comment | bob commented on Food",
    ]);
    expect(await during(post(carol, `/expenses/${id}/comments`, { body: "ok" }))).toEqual([
      "alice: New comment | carol commented on Food",
      "bob: New comment | carol commented on Food",
    ]);

    const dispute = post(h.bob, `/expenses/${id}/dispute`, { reason: "?" });
    expect(await during(dispute)).toEqual(["alice: Expense disputed | bob disputed Food, 20 EGP"]);
    expect(await during(dispute)).toEqual([]);
    expect(await during(post(h.alice, `/expenses/${id}/resolve`))).toEqual([
      "bob: Dispute resolved | alice resolved the dispute about Food, 20 EGP",
      "carol: Dispute resolved | alice resolved the dispute about Food, 20 EGP",
    ]);

    const cancel = post(h.alice, `/expenses/${id}/cancel`);
    expect(await during(cancel)).toEqual(["carol: Expense cancelled | alice cancelled Food, 20 EGP"]);
    expect(await during(cancel)).toEqual([]);
  });

  it("announces offline changes once, and not to people who left", async () => {
    const id = crypto.randomUUID();
    const operation = {
      operationId: crypto.randomUUID(), entityType: "expense", entityId: id, op: "create",
      payload: { title: "Gas", amountMinor: "900", participants: [h.alice, h.bob, carol].map((u) => ({ userId: u.id })) },
    };
    expect(await during(() => sync(h.alice, operation))).toEqual([
      "bob: New expense | alice added Gas, 9 EGP",
      "carol: New expense | alice added Gas, 9 EGP",
    ]);
    expect(await during(() => sync(h.alice, operation))).toEqual([]);

    await api("PATCH", `/households/memberships/${h.bob.membershipId}`, h.bob.token, { status: "left" });
    const edit = { entityType: "expense", entityId: id, op: "update", payload: { amountMinor: "1200" } };
    expect(await during(() => sync(h.alice, edit))).toEqual(["carol: Expense changed | alice changed Gas, now 12 EGP"]);
    expect(await during(() => sync(h.alice, { ...edit, op: "delete", payload: {}, baseVersion: 2 }))).toEqual([
      "carol: Expense cancelled | alice cancelled Gas, 12 EGP",
    ]);
  });

  it("keeps a private note's text out of the notification", async () => {
    const note = { title: "secret", body: "secret" };
    expect(await during(post(h.alice, `/households/${h.id}/notes`, { ...note, recipientId: h.bob.id }))).toEqual([
      "bob: New note for you | alice left you a note",
    ]);
    expect(await during(post(h.alice, `/households/${h.id}/notes`, note))).toEqual([]);
  });

  it("tells each person about their chore turn, and again on the day", async () => {
    // 22:30 UTC is already the next day in Cairo.
    const chore = { title: "Bins", frequency: "daily", rotationUserIds: [h.bob.id, carol.id], firstDueOn: "2098-05-04T22:30:00Z" };
    expect(await during(post(h.alice, `/households/${h.id}/chores`, chore))).toEqual([
      "bob: Your next chore | Bins, due Mon 5 May",
    ]);
    const [turn] = (await api("GET", `/households/${h.id}/chores/assignments`, h.alice.token)).body;
    expect(pushes.data()).toEqual([{ type: "chore_assignment", id: turn.id, householdId: h.id }]);

    const remind = (day: string) => during(() => HouseholdLifeService.remindDueChores(new Date(`${day}T04:00:00Z`)));
    expect(await remind("2098-05-04")).toEqual([]);
    const both = await during(() =>
      Promise.all([1, 2].map(() => HouseholdLifeService.remindDueChores(new Date("2098-05-05T04:00:00Z"))))
    );
    expect(both).toEqual(["bob: Your chore is due today | Bins"]);
    expect(await remind("2098-05-05")).toEqual([]);

    const done = () => api("PATCH", `/chores/assignments/${turn.id}`, h.bob.token, { status: "completed" });
    expect((await during(done))[0]).toMatch(/^carol: Your next chore \| Bins, due /);
  });

  it("tells the flat about a new poll and a new member", async () => {
    const poll = { question: "Pizza?", options: ["yes", "no"] };
    expect(await during(post(h.bob, `/households/${h.id}/polls`, poll))).toEqual([
      "alice: New poll | bob asks: Pizza?",
      "carol: New poll | bob asks: Pizza?",
    ]);
    expect(pushes.data()[0]).toMatchObject({ type: "poll", householdId: h.id });

    const dave = await newUser("dave");
    const join = () => api("POST", "/households/join", dave.token, { inviteCode: h.inviteCode });
    expect(await during(join)).toEqual(
      ["alice", "bob", "carol"].map((name) => `${name}: New flatmate | dave joined Flat`)
    );
    expect(pushes.data()[0]).toEqual({ type: "member", id: dave.id, householdId: h.id });
    expect(await during(join)).toEqual([]); // already a member
  });

  it("writes to each phone in its own language, and keeps it until the phone says otherwise", async () => {
    pushes.stop();
    pushes = await capturePushes({ alice: h.alice, bob: h.bob, carol }, { bob: "ar", carol: "en" });
    expect(await during(() => newExpense(h))).toEqual([
      "bob: مصروف جديد | Groceries، 10.01 ج.م. التسجيل من alice",
    ]);
    const chore = { title: "Bins", rotationUserIds: [h.bob.id], firstDueOn: "2098-05-05T10:00:00Z" };
    expect(await during(post(h.alice, `/households/${h.id}/chores`, chore))).toEqual([
      "bob: مهمتك الجاية | Bins، المعاد الاثنين، 5 مايو",
    ]);

    const fcmToken = `phone-${crypto.randomUUID()}`;
    const register = (extra: object) => api("POST", "/devices", h.alice.token, { fcmToken, ...extra });
    const stored = async () =>
      (await query("SELECT language FROM devices WHERE fcm_token = $1", [fcmToken]))[0].language;
    await register({}); // an app from before languages
    expect(await stored()).toBe("en");
    await register({ language: "ar" });
    await register({});
    expect(await stored()).toBe("ar");
    expect((await register({ language: "fr" })).status).toBe(400);
  });
});
