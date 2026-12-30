import { expect, it } from "vitest";
import { RecurringService } from "../../src/services/recurring.service.js";
import { api, capturePushes, describeApi, expenseInput, Household, newHousehold, query } from "./helpers.js";

describeApi("household life", () => {
  it("advances a chore once, on its own schedule, skipping people who left", async () => {
    const h = await newHousehold();
    const chore = await api("POST", `/households/${h.id}/chores`, h.alice.token, {
      title: "bins", frequency: "daily", rotationUserIds: [h.alice.id, h.bob.id], firstDueOn: "2099-03-01T08:00:00Z",
    });
    const list = async () => (await api("GET", `/households/${h.id}/chores/assignments`, h.alice.token)).body;
    const [first] = await list();
    const done = await Promise.all(
      [1, 2, 3].map(() => api("PATCH", `/chores/assignments/${first.id}`, h.alice.token, { status: "completed" }))
    );
    expect(done.map((r) => r.status)).toEqual([200, 200, 200]);
    const pending = (await list()).filter((a: any) => a.status === "pending");
    expect(pending).toMatchObject([{ assigneeId: h.bob.id, dueOn: "2099-03-02T08:00:00.000Z" }]);
    expect((await api("PATCH", `/chores/assignments/${first.id}`, h.alice.token, { status: "skipped" })).status).toBe(409);

    await api("PATCH", `/households/memberships/${h.alice.membershipId}`, h.alice.token, { status: "away" });
    await api("PATCH", `/households/memberships/${h.bob.membershipId}`, h.bob.token, { status: "left" });
    await api("PATCH", `/chores/assignments/${pending[0].id}`, h.alice.token, { status: "skipped" });
    const rows = await query("SELECT assignee_id FROM chore_assignments WHERE chore_id = $1 AND status = 'pending'", [chore.body.id]);
    expect(rows).toEqual([{ assignee_id: h.alice.id }]);
  });

  it("turns shopping items into one expense however often it is asked", async () => {
    const h = await newHousehold();
    const item = (await api("POST", `/households/${h.id}/shopping`, h.alice.token, { name: "eggs" })).body;
    const body = { itemIds: [item.id], payerId: h.alice.id, amountMinor: "100", participantIds: [h.alice.id, h.bob.id] };
    const results = await Promise.all(
      Array.from({ length: 12 }, () => api("POST", `/households/${h.id}/shopping/to-expense`, h.bob.token, body))
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(11);
    const rows = await query("SELECT created_by FROM expenses WHERE household_id = $1", [h.id]);
    expect(rows).toEqual([{ created_by: h.bob.id }]);
  });

  it("lists items to buy before bought ones", async () => {
    const h = await newHousehold();
    const add = async (name: string) => (await api("POST", `/households/${h.id}/shopping`, h.alice.token, { name })).body;
    const bought = await add("bought");
    await add("needed");
    await api("PATCH", `/shopping/${bought.id}`, h.alice.token, { isBought: true });
    const { body } = await api("GET", `/households/${h.id}/shopping?limit=1`, h.alice.token);
    expect(body.map((i: any) => i.name)).toEqual(["needed"]);
  });

  it("keeps one vote per person and stops at closing", async () => {
    const h = await newHousehold();
    const poll = (await api("POST", `/households/${h.id}/polls`, h.alice.token, { question: "?", options: ["a", "b", "c"] })).body;
    expect(poll.options.map((o: any) => o.optionText)).toEqual(["a", "b", "c"]);
    const vote = (i: number) => api("POST", `/polls/${poll.id}/vote`, h.bob.token, { pollOptionId: poll.options[i].id });
    await Promise.all([vote(0), vote(1), vote(2), vote(0)]);
    const [listed] = (await api("GET", `/households/${h.id}/polls`, h.alice.token)).body;
    expect(listed.options.flatMap((o: any) => o.votes)).toHaveLength(1);
    expect((await api("POST", `/polls/${poll.id}/close`, h.bob.token)).status).toBe(403);
    expect((await api("POST", `/polls/${poll.id}/close`, h.alice.token)).status).toBe(200);
    expect((await vote(1)).body.code).toBe("POLL_CLOSED");
  });
});

describeApi("recurring expenses", () => {
  const create = (h: Household, extra: Record<string, unknown>) =>
    api("POST", `/households/${h.id}/recurring`, h.alice.token, { ...expenseInput(h), rrule: "FREQ=MONTHLY", ...extra });
  const generated = async (h: Household) =>
    (await query("SELECT expense_date FROM expenses WHERE household_id = $1 ORDER BY expense_date", [h.id])).map((r) =>
      r.expense_date.toISOString().slice(0, 10)
    );

  it("catches up on the right days and never twice", async () => {
    const h = await newHousehold();
    const template = await create(h, { startsOn: "2098-12-31" });
    expect(template.body).toMatchObject({ rrule: "FREQ=MONTHLY;BYMONTHDAY=31", amountMinor: "1001" });
    const now = new Date("2099-03-31T04:00:00Z");
    await Promise.all([RecurringService.runDue(now), RecurringService.runDue(now)]);
    await RecurringService.runDue(now);
    expect(await generated(h)).toEqual(["2098-12-31", "2099-01-31", "2099-02-28", "2099-03-31"]);
    const [row] = (await api("GET", `/households/${h.id}/recurring`, h.bob.token)).body;
    expect(row.nextRunOn).toBe("2099-04-30T00:00:00.000Z");
  });

  it("reads the start in the household's time zone", async () => {
    const h = await newHousehold({ timezone: "Africa/Cairo" });
    const { body } = await create(h, { startsOn: "2098-12-31T22:30:00Z" });
    expect(body.nextRunOn).toBe("2099-01-01T00:00:00.000Z");
  });

  it("rejects bad rules and splits, and pauses when the payer leaves", async () => {
    const h = await newHousehold();
    expect((await create(h, { rrule: "FREQ=HOURLY" })).body.code).toBe("INVALID_RRULE");
    expect((await create(h, { splitMethod: "exact" })).status).toBe(400);

    const { body } = await create(h, { payerId: h.bob.id, startsOn: "2097-01-01", rrule: "FREQ=DAILY" });
    await api("PATCH", `/households/memberships/${h.bob.membershipId}`, h.bob.token, { status: "left" });
    await RecurringService.runDue(new Date("2097-01-02T04:00:00Z"));
    expect(await generated(h)).toEqual([]);
    expect((await query("SELECT active FROM recurring_templates WHERE id = $1", [body.id]))[0].active).toBe(false);
  });

  it("skips missed runs on resume and stops when removed", async () => {
    const h = await newHousehold();
    const { body } = await create(h, { startsOn: "2020-01-01", rrule: "FREQ=DAILY" });
    await api("PATCH", `/recurring/${body.id}`, h.alice.token, { active: false });
    const resumed = await api("PATCH", `/recurring/${body.id}`, h.alice.token, { active: true });
    expect(Date.now() - new Date(resumed.body.nextRunOn).getTime()).toBeLessThan(2 * 86_400_000);
    expect((await api("DELETE", `/recurring/${body.id}`, h.alice.token)).status).toBe(200);
    expect((await api("GET", `/households/${h.id}/recurring`, h.alice.token)).body).toEqual([]);
  });

  it("tells everyone once about a bill, however many runs were missed", async () => {
    const h = await newHousehold();
    const pushes = await capturePushes({ alice: h.alice, bob: h.bob });
    try {
      await create(h, { title: "Rent", amountMinor: "500000", startsOn: "2099-05-01" });
      const run = (day: string) => pushes.during(() => RecurringService.runDue(new Date(`${day}T04:00:00Z`)));
      expect(await run("2099-05-01")).toEqual([
        "alice: Recurring bill added | Rent, 5,000 EGP",
        "bob: Recurring bill added | Rent, 5,000 EGP",
      ]);
      expect(pushes.data()[0]).toMatchObject({ type: "expense", householdId: h.id });
      expect(await run("2099-05-01")).toEqual([]);
      expect((await run("2099-07-01"))[0]).toBe("alice: Recurring bill added | Rent, 2 × 5,000 EGP");
    } finally {
      pushes.stop();
    }
  });
});
