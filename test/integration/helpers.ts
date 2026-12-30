import crypto from "crypto";
import { AddressInfo } from "net";
import { afterAll, beforeAll, describe, vi } from "vitest";
import { app } from "../../src/app.js";
import { pool } from "../../src/db/index.js";

let base = "";

/** Like describe, with the API running. Skipped when no test database is configured. */
export function describeApi(name: string, fn: () => void) {
  describe.skipIf(!process.env.TEST_DATABASE_URL)(name, () => {
    let server: ReturnType<typeof app.listen>;
    beforeAll(async () => {
      server = app.listen(0);
      await new Promise((resolve) => server.once("listening", resolve));
      base = `http://localhost:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => {
      server.close(); // the pool stays open for the file's other groups and ends with the worker
    });
    fn();
  });
}

// A different address per test file run, so files don't share rate limits.
const ip = `10.${crypto.randomInt(256)}.${crypto.randomInt(256)}.${crypto.randomInt(256)}`;

export async function api(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await fetch(base + (/^\/(uploads|api)\//.test(path) ? path : `/api/v1${path}`), {
    method,
    redirect: "manual",
    headers: {
      "x-forwarded-for": ip,
      ...(body !== undefined && { "content-type": "application/json" }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // not JSON, for example an image
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

export interface User {
  id: string;
  token: string;
}

export async function newUser(name = "user"): Promise<User> {
  const email = `${name}-${crypto.randomUUID()}@example.com`;
  const res = await api("POST", "/auth/register", undefined, { email, password: "password1", displayName: name });
  if (res.status !== 201) throw new Error(`register failed: ${JSON.stringify(res.body)}`);
  return { id: res.body.user.id, token: res.body.tokens.accessToken };
}

/** A household where alice is the admin and bob a member. */
export async function newHousehold(options: { currency?: string; timezone?: string } = {}) {
  const [alice, bob] = await Promise.all([newUser("alice"), newUser("bob")]);
  const created = await api("POST", "/households", alice.token, { name: "Flat", ...options });
  const inviteCode = created.body.inviteCode as string;
  const joined = await api("POST", "/households/join", bob.token, { inviteCode });
  return {
    id: created.body.household.id as string,
    inviteCode,
    alice: { ...alice, membershipId: created.body.membership.id as string },
    bob: { ...bob, membershipId: joined.body.membership.id as string },
  };
}

export type Household = Awaited<ReturnType<typeof newHousehold>>;

export const expenseInput = (h: Household, extra: Record<string, unknown> = {}) => ({
  payerId: h.alice.id,
  title: "Groceries",
  amountMinor: "1001",
  participants: [{ userId: h.alice.id }, { userId: h.bob.id }],
  ...extra,
});

export async function newExpense(h: Household, extra: Record<string, unknown> = {}) {
  const res = await api("POST", `/households/${h.id}/expenses`, h.alice.token, expenseInput(h, extra));
  if (res.status !== 201) throw new Error(`expense failed: ${JSON.stringify(res.body)}`);
  return res.body;
}

export const query = async (text: string, params: unknown[] = []) => (await pool.query(text, params)).rows;

/** Net balance per user, as strings. Each person can only read their own. */
export async function netBalances(h: Household): Promise<Record<string, string>> {
  const own = await Promise.all(
    [h.alice, h.bob].map(async (u) => (await api("GET", `/households/${h.id}/balances`, u.token)).body.balances)
  );
  return Object.fromEntries(own.flat().map((b: any) => [b.userId, b.netBalanceMinor]));
}

export const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/**
 * Stands in for Firebase until `stop` is called. `during` runs something and returns the
 * notifications it caused as "name: title | body", sorted, with their data in `data`.
 */
export async function capturePushes(people: Record<string, User>, languages: Record<string, string> = {}) {
  const names = new Map<string, string>();
  for (const [name, user] of Object.entries(people)) {
    const fcmToken = `phone-${crypto.randomUUID()}`;
    names.set(fcmToken, name);
    await api("POST", "/devices", user.token, { fcmToken, language: languages[name] });
  }
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({
    project_id: "p", client_email: "svc@p", private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  });

  let seen: { text: string; data: Record<string, string> }[] = [];
  const real = fetch;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("https://oauth2.")) return Response.json({ access_token: "t", expires_in: 3600 });
    if (!url.startsWith("https://fcm.")) return real(url, init);
    const { token, notification, data } = JSON.parse(init.body as string).message;
    if (names.has(token)) seen.push({ text: `${names.get(token)}: ${notification.title} | ${notification.body}`.replace(/[\u2068\u2069]/g, ""), data });
    return new Response("{}");
  });

  // What Vercel provides in production: work to finish after the response.
  const context = Symbol.for("@vercel/request-context");
  const background: Promise<unknown>[] = [];
  Object.assign(globalThis, { [context]: { get: () => ({ waitUntil: (p: Promise<unknown>) => background.push(p) }) } });

  return {
    async during(act: () => Promise<unknown>) {
      seen = [];
      await act();
      while (background.length) await Promise.all(background.splice(0));
      return seen.map((s) => s.text).sort();
    },
    data: () => seen.map((s) => s.data),
    stop() {
      vi.unstubAllGlobals();
      process.env.FCM_SERVICE_ACCOUNT_JSON = "";
      delete (globalThis as Record<symbol, unknown>)[context];
    },
  };
}
