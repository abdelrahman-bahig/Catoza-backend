import crypto from "crypto";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { parseArgs } from "util";

/**
 * Publishes a release APK on the landing page and to the app's updater:
 *   npm run release:apk -- <app folder>/build/outputs/apk/release [--min <versionCode>]
 * Reads the version from the output-metadata.json that Gradle writes next to the APK.
 * `--min` makes every older version update before it can be used. It also works without a folder,
 * to require a version that is already published.
 */
const { values, positionals } = parseArgs({ allowPositionals: true, options: { min: { type: "string" } } });
const [source] = positionals;
if (!source && values.min === undefined) {
  throw new Error("Give the folder that holds the release APK and output-metadata.json, or --min <versionCode>");
}

const RELEASE_FILE = "src/release.ts";
type Release = typeof import("../release.js").release;
const { release: current }: { release: Release } = await import(pathToFileURL(path.resolve(RELEASE_FILE)).href);

function read(folder: string) {
  const metadata = JSON.parse(fs.readFileSync(path.join(folder, "output-metadata.json"), "utf8"));
  const [{ versionName, versionCode, outputFile }] = metadata.elements;
  if (metadata.applicationId !== "com.abdobahig.catoza" || metadata.variantName !== "release") {
    throw new Error(`Expected the release build of com.abdobahig.catoza, got ${metadata.variantName} of ${metadata.applicationId}`);
  }
  if (!/^[\w.-]+$/.test(versionName)) throw new Error(`Unexpected version name ${versionName}`);
  // Phones only install an update with a higher code, so anything else would never reach them.
  if (!Number.isInteger(versionCode) || versionCode <= current.versionCode) {
    throw new Error(`versionCode must be higher than ${current.versionCode}, which is already published, but is ${versionCode}`);
  }
  // The name is in the file's address, which must never serve two different builds.
  if (versionName === current.version) throw new Error(`Version ${versionName} is already published. Change versionName too`);
  const apk = fs.readFileSync(path.join(folder, outputFile));
  return {
    apk,
    details: {
      version: versionName as string,
      versionCode: versionCode as number,
      file: `/app/catoza-${versionName}.apk`,
      bytes: apk.length,
      sha256: crypto.createHash("sha256").update(apk).digest("hex"),
    },
  };
}

const next = source ? read(source) : undefined;
const release: Release = { ...current, ...next?.details };
if (values.min !== undefined) {
  const min = Number(values.min);
  // Requiring a version nobody can download would lock everyone out.
  if (!/^\d+$/.test(values.min) || min < 1 || min > release.versionCode) {
    throw new Error(`--min must be a versionCode from 1 to ${release.versionCode}, the one being offered`);
  }
  release.minVersionCode = min;
}

if (next) {
  // Only the newest APK is kept, because every one adds its full size to the deployment.
  fs.mkdirSync("public/app", { recursive: true });
  for (const old of fs.readdirSync("public/app")) if (/^catoza-.*\.apk$/.test(old)) fs.rmSync(path.join("public/app", old));
  fs.writeFileSync(path.join("public", release.file), next.apk);
}
fs.writeFileSync(
  RELEASE_FILE,
  `/** The APK that the landing page and the app's updater offer. Written by \`npm run release:apk\`, so don't edit it by hand. */\nexport const release = ${JSON.stringify(release, null, 2)};\n`
);
console.log(`Catoza ${release.version} (${release.bytes} bytes) is ready in public${release.file}. Required from versionCode ${release.minVersionCode}.`);
