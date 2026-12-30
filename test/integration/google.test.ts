import crypto from "crypto";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, describeApi, query } from "./helpers.js";

const CLIENT = "test-client.apps.googleusercontent.com";
const pair = () => crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const google = pair();

function token(claims: Record<string, unknown> = {}, key = google.privateKey, options: jwt.SignOptions = {}) {
  return jwt.sign(
    { sub: crypto.randomUUID(), email: `g-${crypto.randomUUID()}@example.com`, email_verified: true, name: "Mona", ...claims },
    key,
    { algorithm: "RS256", keyid: "k1", audience: CLIENT, issuer: "https://accounts.google.com", expiresIn: 3600, ...options }
  );
}
const signIn = (idToken: string) => api("POST", "/auth/google", undefined, { idToken, deviceName: "test" });

describeApi("Google sign-in", () => {
  beforeAll(() => {
    const real = fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      url === "https://www.googleapis.com/oauth2/v1/certs" ? Promise.resolve(Response.json({ k1: google.publicKey })) : real(url, init)
    );
  });
  afterAll(() => vi.unstubAllGlobals());

  it("creates an account once and finds it again, even after the email changes", async () => {
    const sub = crypto.randomUUID();
    const first = await signIn(token({ sub, picture: "https://example.com/p.jpg" }));
    expect(first.status).toBe(201);
    expect(first.body.user).toMatchObject({ displayName: "Mona", avatarUrl: "https://example.com/p.jpg" });
    expect(first.body).not.toHaveProperty("created");
    const again = await signIn(token({ sub, email: `new-${crypto.randomUUID()}@example.com` }));
    expect(again.status).toBe(200);
    expect(again.body.user.id).toBe(first.body.user.id);
    expect((await api("GET", "/auth/me", again.body.tokens.accessToken)).status).toBe(200);
  });

  it("creates one account when two first sign-ins arrive together", async () => {
    const claims = { sub: crypto.randomUUID(), email: `twice-${crypto.randomUUID()}@example.com` };
    const all = await Promise.all([1, 2, 3, 4].map(() => signIn(token(claims))));
    expect(new Set(all.map((r) => r.body.user?.id)).size).toBe(1);
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 201]);
  });

  it("gives an existing account to the verified owner and locks out whoever registered it", async () => {
    const email = `owner-${crypto.randomUUID()}@example.com`;
    const old = await api("POST", "/auth/register", undefined, { email, password: "password1", displayName: "Old" });
    await api("POST", "/devices", old.body.tokens.accessToken, { fcmToken: `token-${crypto.randomUUID()}` });

    const sub = crypto.randomUUID();
    const linked = await signIn(token({ sub, email: email.toUpperCase() }));
    expect(linked.status).toBe(200);
    expect(linked.body.user).toMatchObject({ id: old.body.user.id, displayName: "Old" });

    expect((await api("POST", "/auth/login", undefined, { email, password: "password1" })).status).toBe(401);
    expect((await api("POST", "/auth/refresh", undefined, { refreshToken: old.body.tokens.refreshToken })).status).toBe(401);
    expect(await query("SELECT 1 FROM devices WHERE user_id = $1", [old.body.user.id])).toHaveLength(0);

    // Later sign-ins must not sign the other phones out again.
    expect((await signIn(token({ sub, email }))).status).toBe(200);
    expect((await api("POST", "/auth/refresh", undefined, { refreshToken: linked.body.tokens.refreshToken })).status).toBe(200);

    const other = await signIn(token({ email }));
    expect([other.status, other.body.code]).toEqual([409, "GOOGLE_ACCOUNT_MISMATCH"]);
  });

  it("uses the Google photo unless the person chose their own", async () => {
    const photo = (id: string, size = "s96-c") => `https://lh3.googleusercontent.com/a/${id}=${size}`;
    const email = `photo-${crypto.randomUUID()}@example.com`;
    const sub = crypto.randomUUID();
    await api("POST", "/auth/register", undefined, { email, password: "password1", displayName: "Old" });
    const avatar = async (picture?: string) => (await signIn(token({ sub, email, picture }))).body;

    expect((await avatar()).user.avatarUrl).toBeNull();
    expect((await avatar(photo("one"))).user.avatarUrl).toBe(photo("one", "s512-c"));
    expect((await avatar(photo("two"))).user.avatarUrl).toBe(photo("two", "s512-c"));
    const last = await avatar();
    expect(last.user.avatarUrl).toBe(photo("two", "s512-c"));

    const own = "https://example.com/own.jpg";
    await api("PATCH", "/auth/me", last.tokens.accessToken, { avatarUrl: own });
    expect((await avatar(photo("three"))).user.avatarUrl).toBe(own);
  });

  it("refuses tokens that Google didn't issue for this app", async () => {
    const bad = {
      "another signer": token({}, pair().privateKey),
      "another app": token({}, google.privateKey, { audience: "other.apps.googleusercontent.com" }),
      "another issuer": token({}, google.privateKey, { issuer: "https://evil.example" }),
      expired: token({}, google.privateKey, { expiresIn: -10 }),
      "unknown key": token({}, google.privateKey, { keyid: "k2" }),
      "inherited key name": token({}, google.privateKey, { keyid: "constructor" }),
      "unverified email": token({ email_verified: false }),
      "signed with the public key": jwt.sign({ sub: "1", email: "a@b.co", email_verified: true }, "x", { keyid: "k1", audience: CLIENT, issuer: "https://accounts.google.com" }),
      nonsense: "not a token, but long enough",
    };
    for (const [name, idToken] of Object.entries(bad)) {
      const res = await signIn(idToken);
      expect([res.status, res.body.code], name).toEqual([401, "INVALID_GOOGLE_TOKEN"]);
    }
  });

  it("says so when Google sign-in isn't set up", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    const res = await signIn(token());
    vi.unstubAllEnvs();
    expect([res.status, res.body.code]).toEqual([503, "GOOGLE_NOT_CONFIGURED"]);
  });
});
