import { expect, it, vi } from "vitest";
import { api, describeApi, newHousehold, newUser } from "./helpers.js";

/** The helper adds /api/v1, which these public pages don't have. */
const page = (path: string, headers = {}) => api("GET", `/api/../${path}`, undefined, undefined, headers);

describeApi("invite links", () => {
  it("says which flat a code is for before joining", async () => {
    const h = await newHousehold();
    const carol = await newUser("carol");
    const preview = (token: string, inviteCode: string) => api("POST", "/households/join/preview", token, { inviteCode });

    expect((await preview(carol.token, h.inviteCode.toLowerCase())).body).toEqual({ householdId: h.id, name: "Flat", alreadyMember: false });
    expect((await api("GET", "/households/my", carol.token)).body).toEqual([]);
    expect((await preview(h.bob.token, h.inviteCode)).body.alreadyMember).toBe(true);
    expect((await preview(carol.token, "ZZZZZZZZ")).body.code).toBe("INVALID_INVITE_CODE");
    expect((await api("POST", "/households/join/preview", undefined, { inviteCode: h.inviteCode })).status).toBe(401);

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 15 * 86_400_000 });
    try {
      // The tokens expire too, so ask the service directly.
      const { HouseholdService } = await import("../../src/services/household.service.js");
      await expect(HouseholdService.previewInvite(carol.id, h.inviteCode)).rejects.toMatchObject({ code: "INVITE_CODE_EXPIRED" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a page that opens the app, in the reader's language", async () => {
    const english = await page("join/abcd1234");
    expect(english.status).toBe(200);
    expect(english.body).toContain("intent://join/ABCD1234#Intent;scheme=catoza;package=com.abdobahig.catoza;");
    expect(english.body).not.toContain("isn't on this phone");
    const missing = await page("join/ABCD1234?missing=1");
    expect(missing.body).toContain("isn't on this phone");
    expect(missing.body).toContain('href="/#install"');
    expect((await page("join/ABCD1234", { "accept-language": "ar-EG,ar;q=0.9,en;q=0.8" })).body).toContain('dir="rtl"');
  });

  it("never puts a malformed code in the page", async () => {
    const res = await page(`join/${encodeURIComponent('"><script>x</script>')}`);
    expect(res.status).toBe(404);
    expect(res.body).not.toContain("<script");
  });

  it("lets Android open the links in the app", async () => {
    const [statement] = (await page(".well-known/assetlinks.json")).body;
    expect(statement.target.package_name).toBe("com.abdobahig.catoza");
    expect(statement.target.sha256_cert_fingerprints[0]).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });
});
