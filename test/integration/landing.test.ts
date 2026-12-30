import crypto from "crypto";
import { readFile } from "fs/promises";
import { expect, it } from "vitest";
import { release } from "../../src/release.js";
import { api, describeApi } from "./helpers.js";

/** The helper adds /api/v1, which these public pages don't have. */
const page = (path: string, headers = {}) => api("GET", `/api/../${path}`, undefined, undefined, headers);

describeApi("landing page", () => {
  it("offers the app in the reader's language", async () => {
    const english = await page("");
    expect(english.status).toBe(200);
    expect(english.body).toContain('href="/download"');
    expect(english.body).toContain(`Version ${release.version}`);
    expect((await page("", { "accept-language": "ar-EG,ar;q=0.9,en;q=0.8" })).body).toContain('dir="rtl"');
    expect((await page("?lang=en", { "accept-language": "ar" })).body).toContain('dir="ltr"');
  });

  it("has every picture and font it uses", async () => {
    for (const language of ["en", "ar"]) {
      const { body } = await page(`?lang=${language}`);
      const files = new Set<string>(body.match(/\/site\/[\w.-]+/g));
      expect(files.size).toBeGreaterThan(5);
      for (const file of files) expect((await page(file.slice(1))).status, file).toBe(200);
    }
  });

  it("downloads the APK it describes", async () => {
    const link = await page("download");
    expect(link.status).toBe(302);
    expect(link.headers.get("location")).toBe(release.file);
    const file = await page(release.file.slice(1));
    expect(file.headers.get("content-type")).toBe("application/vnd.android.package-archive");
    const apk = await readFile(`public${release.file}`);
    expect(apk.length).toBe(release.bytes);
    expect(crypto.createHash("sha256").update(apk).digest("hex")).toBe(release.sha256);
  });

  it("tells the app about the same APK, without signing in", async () => {
    const { status, body, headers } = await api("GET", "/app/latest");
    expect(status).toBe(200);
    expect(body).toEqual({
      version: release.version, versionCode: release.versionCode, minVersionCode: release.minVersionCode,
      url: release.file, bytes: release.bytes, sha256: release.sha256,
    });
    expect(headers.get("cache-control")).toBe("no-store"); // a stale answer would hide an update
    expect(body.minVersionCode).toBeLessThanOrEqual(body.versionCode);
    expect((await page(body.url.slice(1))).status).toBe(200);
  });
});
