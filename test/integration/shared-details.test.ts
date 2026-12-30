import { expect, it } from "vitest";
import { api, describeApi, newHousehold, newUser } from "./helpers.js";

describeApi("details shared with the flat", () => {
  it("shows a Vodafone Cash number to flatmates", async () => {
    const h = await newHousehold();
    const saved = await api("PATCH", "/auth/me", h.alice.token, { vodafoneNumber: " 01012345678 " });
    expect(saved.body.vodafoneNumber).toBe("01012345678");
    expect((await api("GET", "/auth/me", h.alice.token)).body.vodafoneNumber).toBe("01012345678");

    const members = (await api("GET", `/households/${h.id}/members`, h.bob.token)).body;
    expect(members.find((m: any) => m.userId === h.alice.id).vodafoneNumber).toBe("01012345678");
    const snapshot = (await api("GET", `/sync/snapshot/${h.id}`, h.bob.token)).body;
    expect(snapshot.members.find((m: any) => m.userId === h.alice.id).vodafoneNumber).toBe("01012345678");
  });

  it("lets any member change the flat's details, and nobody else see them", async () => {
    const h = await newHousehold();
    const { cursor } = (await api("GET", `/sync/snapshot/${h.id}`, h.alice.token)).body;
    const path = `/households/${h.id}`;
    const saved = await api("PATCH", path, h.bob.token, { wifiName: "Flat 5", wifiPassword: "secret", address: "Zamalek" });
    expect(saved.status).toBe(200);
    expect(saved.body.inviteCodeHash).toBeUndefined();

    const pulled = (await api("GET", `/sync/pull?cursor=${cursor}`, h.alice.token)).body;
    const change = pulled.changes.find((c: any) => c.entityType === "household");
    expect(change.data).toMatchObject({ wifiName: "Flat 5", wifiPassword: "secret", address: "Zamalek", name: "Flat" });

    // Only what is sent changes, and an empty value clears.
    const cleared = await api("PATCH", path, h.alice.token, { address: "" });
    expect(cleared.body).toMatchObject({ address: null, wifiName: "Flat 5" });
    expect((await api("PATCH", path, h.alice.token, {})).status).toBe(400);

    const stranger = await newUser("stranger");
    expect((await api("PATCH", path, stranger.token, { address: "x" })).status).toBe(403);
    await api("PATCH", `/households/memberships/${h.bob.membershipId}`, h.bob.token, { status: "left" });
    expect((await api("PATCH", path, h.bob.token, { address: "x" })).status).toBe(403);
  });

  it("keeps how a payment was made", async () => {
    const h = await newHousehold();
    const input = { fromUser: h.bob.id, toUser: h.alice.id, amountMinor: "500" };
    const paid = await api("POST", `/households/${h.id}/settlements`, h.bob.token, { ...input, method: "vodafone" });
    expect(paid.body.method).toBe("vodafone");

    const older = (await api("POST", `/households/${h.id}/settlements`, h.bob.token, input)).body;
    expect(older.method).toBeNull();
    await api("POST", `/settlements/${older.id}/confirm`, h.alice.token);
    expect((await api("PATCH", `/settlements/${older.id}`, h.alice.token, { method: "cash" })).status).toBe(404);
    const set = await api("PATCH", `/settlements/${older.id}`, h.bob.token, { method: "cash" });
    expect(set.body).toMatchObject({ method: "cash", status: "confirmed" });
    const snapshot = (await api("GET", `/sync/snapshot/${h.id}`, h.alice.token)).body;
    expect(snapshot.settlements.map((s: any) => s.method).sort()).toEqual(["cash", "vodafone"]);
  });
});
