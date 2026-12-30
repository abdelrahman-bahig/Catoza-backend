import { execFile } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, describe, it } from "vitest";

const script = path.resolve("src/scripts/release-apk.ts");
const tsx = path.resolve("node_modules/.bin/tsx");
const dirs: string[] = [];
afterAll(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/** A copy of the project's layout with version 1.0 published, so the script never runs on the project itself. */
function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catoza-release-"));
  dirs.push(dir);
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  write("package.json", '{"type":"module"}');
  write("public/app/catoza-1.0.apk", "old");
  write("src/release.ts", `export const release = ${JSON.stringify({
    version: "1.0", versionCode: 5, minVersionCode: 3, file: "/app/catoza-1.0.apk", bytes: 3, sha256: "x",
  })};`);
  return {
    run: (...args: string[]) =>
      new Promise<{ ok: boolean; output: string }>((resolve) =>
        execFile(tsx, [script, ...args], { cwd: dir }, (err, out, stderr) => resolve({ ok: !err, output: out + stderr }))
      ),
    build(versionName: string, versionCode: number, applicationId = "com.abdobahig.catoza") {
      write("out/app.apk", `apk ${versionName}`);
      write("out/output-metadata.json", JSON.stringify({
        applicationId, variantName: "release", elements: [{ versionName, versionCode, outputFile: "app.apk" }],
      }));
    },
    published: () => JSON.parse(fs.readFileSync(path.join(dir, "src/release.ts"), "utf8").match(/\{[\s\S]*\}/)![0]),
    apks: () => fs.readdirSync(path.join(dir, "public/app")),
  };
}

// Each case starts processes, so they run side by side.
describe.concurrent("release:apk", { timeout: 30_000 }, () => {
  it("publishes a newer build and keeps the required version", async ({ expect }) => {
    const { build, run, published, apks } = project();
    build("1.1", 6);
    expect(await run("out")).toMatchObject({ ok: true });
    expect(published()).toEqual({
      version: "1.1", versionCode: 6, minVersionCode: 3, file: "/app/catoza-1.1.apk", bytes: 7,
      sha256: crypto.createHash("sha256").update("apk 1.1").digest("hex"),
    });
    expect(apks()).toEqual(["catoza-1.1.apk"]);
  });

  it("requires a version with the build or later on", async ({ expect }) => {
    const { build, run, published, apks } = project();
    build("1.1", 6);
    expect((await run("out", "--min", "4")).ok).toBe(true);
    expect(published()).toMatchObject({ versionCode: 6, minVersionCode: 4 });
    expect((await run("--min", "6")).ok).toBe(true);
    expect(published()).toMatchObject({ version: "1.1", versionCode: 6, minVersionCode: 6 });
    expect(apks()).toEqual(["catoza-1.1.apk"]);
  });

  it.for<[string, [string, number, string?], string[], string]>([
    ["the same versionCode", ["1.1", 5], ["out"], "versionCode must be higher"],
    ["the same versionName", ["1.0", 6], ["out"], "already published"],
    ["another app", ["1.1", 6, "com.abdobahig.catoza.dev"], ["out"], "Expected the release build"],
    ["requiring a version that isn't offered", ["1.1", 6], ["out", "--min", "7"], "--min must be"],
    ["no arguments", ["1.1", 6], [], "Give the folder"],
  ])("refuses %s and changes nothing", async ([, app, args, message], { expect }) => {
    const { build, run, published, apks } = project();
    const before = published();
    build(...app);
    const result = await run(...args);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(message);
    expect(published()).toEqual(before);
    expect(apks()).toEqual(["catoza-1.0.apk"]);
  });
});
