import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import pg from "pg";
import { afterEach, expect, it, vi } from "vitest";
import { pool } from "../../src/db/index.js";
import { HealthService } from "../../src/services/health.service.js";
import { UploadService } from "../../src/services/upload.service.js";
import { sendToUsers } from "../../src/services/notification.service.js";
import { api, describeApi, newExpense, newHousehold, newUser, PNG, query } from "./helpers.js";

describeApi("auth", () => {
  const account = () => ({ email: `U-${crypto.randomUUID()}@Example.com`, password: "password1", displayName: "U" });

  it("registers an email once, whatever its case", async () => {
    const user = account();
    const results = await Promise.all([
      api("POST", "/auth/register", undefined, user),
      api("POST", "/auth/register", undefined, { ...user, email: user.email.toLowerCase() }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await api("POST", "/auth/login", undefined, user)).status).toBe(200);
  });

  it("exchanges a refresh token exactly once", async () => {
    const { refreshToken, accessToken } = (await api("POST", "/auth/register", undefined, account())).body.tokens;
    const results = await Promise.all([1, 2, 3].map(() => api("POST", "/auth/refresh", undefined, { refreshToken })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401]);
    expect((await api("GET", "/auth/me", accessToken)).status).toBe(200);
    expect((await api("GET", "/auth/me", refreshToken)).status).toBe(401);
  });

  it("limits password guessing", async () => {
    const user = account();
    await api("POST", "/auth/register", undefined, user);
    const guess = () => api("POST", "/auth/login", undefined, { ...user, password: "wrong" });
    for (let i = 0; i < 10; i++) expect((await guess()).status).toBe(401);
    const blocked = await guess();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describeApi("requests", () => {
  it("runs cron with its secret over GET and POST only", async () => {
    for (const method of ["GET", "POST"]) {
      expect((await api(method, "/internal/cron/daily", "test-cron-secret")).status).toBe(200);
      expect((await api(method, "/internal/cron/daily", "wrong")).status).toBe(401);
    }
    const user = await newUser();
    expect((await api("GET", "/internal/cron/daily", user.token)).status).toBe(401);
  });

  it("answers malformed and oversized bodies with 4xx", async () => {
    const user = await newUser();
    expect((await api("PATCH", "/auth/me", user.token, { displayName: "x".repeat(1_100_000) })).status).toBe(413);
    expect((await api("PATCH", "/auth/me", user.token, [])).status).toBe(400);
    expect((await api("GET", "/health")).body.status).toBe("healthy");
  });
});

describeApi("health", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.env.FCM_SERVICE_ACCOUNT_JSON = "";
    HealthService.clearCache();
  });

  it("reports each service, together and alone", async () => {
    const all = await api("GET", "/health");
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({
      status: "healthy",
      database: { status: "ok" },
      services: {
        database: { status: "ok" },
        schema: { status: "ok" },
        storage: { status: "not_configured" },
        push: { status: "not_configured" },
      },
    });
    expect((await api("GET", "/health/database")).body).toMatchObject({ service: "database", status: "ok" });
    expect((await api("GET", "/health/nothing")).status).toBe(404);
  });

  it("stays up when an optional service fails, without exposing why, and caches the result", async () => {
    const send = vi.fn().mockRejectedValue(new Error("secret-bucket denied"));
    vi.spyOn(UploadService, "getS3Client").mockReturnValue({ send } as never);
    process.env.FCM_SERVICE_ACCOUNT_JSON = "not json";
    const all = await api("GET", "/health");
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({
      status: "degraded",
      services: { database: { status: "ok" }, storage: { status: "error" }, push: { status: "error" } },
    });
    expect(JSON.stringify(all.body)).not.toContain("secret-bucket");
    expect((await api("GET", "/health/storage")).status).toBe(503);
    expect(send).toHaveBeenCalledTimes(1);

    send.mockResolvedValue({});
    HealthService.clearCache();
    expect((await api("GET", "/health/storage")).body.status).toBe("ok");
  });

  it("answers 503 when the database is down", async () => {
    vi.spyOn(pool, "query").mockRejectedValue(new Error("down") as never);
    const all = await api("GET", "/health");
    expect(all.status).toBe(503);
    expect(all.body.services.database.status).toBe("error");
  });
});

describeApi("receipts", () => {
  process.env.UPLOADS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "uploads-"));

  it("serves receipts through signed links and avatars publicly", async () => {
    const h = await newHousehold();
    const upload = async (type: string) =>
      (await api("POST", "/api/v1/uploads/direct", h.alice.token, { imageBase64: PNG, type })).body;
    const receipt = await upload("receipts");
    const bare = receipt.url.split("?")[0];
    expect((await api("GET", receipt.url)).status).toBe(200);
    expect((await api("GET", bare)).status).toBe(403);
    expect((await api("GET", receipt.url.replace(/exp=\d+/, "exp=9999999999"))).status).toBe(403);

    // The client sends the signed link back; only the path is stored, and each response signs it anew.
    const expense = await newExpense(h, { receiptUrl: receipt.url });
    expect((await query("SELECT receipt_url FROM expenses WHERE id = $1", [expense.id]))[0].receipt_url).toBe(bare);
    const [listed] = (await api("GET", `/households/${h.id}/expenses`, h.bob.token)).body;
    const image = await api("GET", listed.receiptUrl);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect((await api("GET", (await api("GET", `/expenses/${expense.id}/receipt`, h.bob.token)).body.url)).status).toBe(200);

    const other = await newHousehold();
    const stolen = await api("POST", `/households/${other.id}/expenses`, other.alice.token, {
      payerId: other.alice.id, title: "x", amountMinor: 1, participants: [{ userId: other.alice.id }], receiptUrl: bare,
    });
    expect(stolen.body.code).toBe("INVALID_RECEIPT");

    const avatar = await upload("avatars");
    expect((await api("GET", avatar.url)).headers.get("cache-control")).toContain("public");
  });
});

describeApi("push notifications", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.FCM_SERVICE_ACCOUNT_JSON = "";
  });

  it("sends to a user's devices and forgets dead ones", async () => {
    const [first, second] = [await newUser(), await newUser()];
    const tokens = { live: `live-${crypto.randomUUID()}`, dead: `dead-${crypto.randomUUID()}` };
    await api("POST", "/devices", first.token, { fcmToken: tokens.live });
    // The phone changes hands: only the new user keeps it.
    expect((await api("POST", "/devices", second.token, { fcmToken: tokens.live })).status).toBe(201);
    await api("POST", "/devices", second.token, { fcmToken: tokens.dead });

    const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({
      project_id: "p", client_email: "svc@p", private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
    });
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("oauth2")) return Response.json({ access_token: "t", expires_in: 3600 });
      const { token } = JSON.parse(init.body as string).message;
      sent.push(token);
      return new Response("{}", { status: token === tokens.dead ? 404 : 200 });
    });
    await sendToUsers([first.id, second.id], { write: () => ({ title: "t", body: "b" }), data: {} });
    expect(sent.sort()).toEqual([tokens.dead, tokens.live].sort());
    const left = await query("SELECT fcm_token FROM devices WHERE user_id = $1", [second.id]);
    expect(left).toEqual([{ fcm_token: tokens.live }]);
  });
});

describeApi("migrations", () => {
  it("adopts a database set up by the old script, and can run again", async () => {
    const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await admin.connect();
    const name = `legacy_test_${crypto.randomBytes(4).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.pathname = `/${name}`;
    try {
      const legacy = new pg.Client({ connectionString: url.href });
      await legacy.connect();
      for (const file of ["0000_gifted_storm.sql", "0001_brown_eternals.sql"]) {
        await legacy.query(fs.readFileSync(`src/db/migrations/${file}`, "utf8"));
      }
      await legacy.query("INSERT INTO users (email, display_name, password_hash) VALUES ('a@b.c', 'A', 'x')");
      const migrate = () =>
        execFileSync("npx", ["tsx", "src/db/migrate.ts"], { env: { ...process.env, DATABASE_URL: url.href } });
      migrate();
      migrate();
      const { rows } = await legacy.query(
        "SELECT (SELECT count(*)::int FROM users) AS users, to_regclass('rate_limits') IS NOT NULL AS migrated"
      );
      await legacy.end();
      expect(rows[0]).toEqual({ users: 1, migrated: true });
    } finally {
      await admin.query(`DROP DATABASE ${name}`);
      await admin.end();
    }
  }, 30_000);
});
