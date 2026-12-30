import { defineConfig } from "vitest/config";

const databaseUrl = process.env.TEST_DATABASE_URL;

// Set explicitly, even when empty, so values in .env (real database, real storage) are never used.
const env = {
  NODE_ENV: "test",
  LOG_LEVEL: process.env.LOG_LEVEL ?? "silent",
  DATABASE_URL: databaseUrl ?? "postgres://unused@localhost:1/unused_test",
  JWT_SECRET: "test-access-secret",
  JWT_REFRESH_SECRET: "test-refresh-secret",
  JWT_EXPIRES_IN: "",
  JWT_REFRESH_EXPIRES_IN: "",
  CRON_SECRET: "test-cron-secret",
  TRUST_PROXY: "1",
  CORS_ORIGINS: "",
  RECEIPT_MAX_BYTES: "",
  FCM_SERVICE_ACCOUNT_JSON: "",
  GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",
  R2_URL: "",
  R2_ENDPOINT: "",
  R2_BUCKET: "",
  R2_ACCOUNT_ID: "",
  R2_ACCESS_KEY_ID: "",
  R2_SECRET_ACCESS_KEY: "",
  R2_PUBLIC_URL: "",
};

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["src/**/*.test.ts"], env } },
      {
        test: {
          name: "integration",
          // Without a database these are reported as skipped; CI always provides one.
          include: ["test/integration/**/*.test.ts"],
          globalSetup: databaseUrl ? ["test/integration/global-setup.ts"] : [],
          testTimeout: 15_000,
          env,
        },
      },
    ],
  },
});
