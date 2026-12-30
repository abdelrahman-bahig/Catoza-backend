import crypto from "crypto";
import fs from "fs";
import path from "path";

/**
 * Puts a release APK on the landing page: npm run release:apk -- <app folder>/build/outputs/apk/release
 * Reads the version from the output-metadata.json that Gradle writes next to the APK.
 */
const [source] = process.argv.slice(2);
if (!source) throw new Error("Give the folder that holds the release APK and output-metadata.json");

const metadata = JSON.parse(fs.readFileSync(path.join(source, "output-metadata.json"), "utf8"));
const [{ versionName, versionCode, outputFile }] = metadata.elements;
if (metadata.applicationId !== "com.abdobahig.catoza" || metadata.variantName !== "release") {
  throw new Error(`Expected the release build of com.abdobahig.catoza, got ${metadata.variantName} of ${metadata.applicationId}`);
}
if (!/^[\w.-]+$/.test(versionName)) throw new Error(`Unexpected version name ${versionName}`);

const apk = fs.readFileSync(path.join(source, outputFile));
const release = {
  version: versionName,
  versionCode,
  file: `/app/catoza-${versionName}.apk`,
  bytes: apk.length,
  sha256: crypto.createHash("sha256").update(apk).digest("hex"),
};

// Only the newest APK is kept, because every one adds its full size to the deployment.
fs.mkdirSync("public/app", { recursive: true });
for (const old of fs.readdirSync("public/app")) if (/^catoza-.*\.apk$/.test(old)) fs.rmSync(path.join("public/app", old));
fs.writeFileSync(path.join("public", release.file), apk);
fs.writeFileSync(
  "src/release.ts",
  `/** The APK the landing page offers. Written by \`npm run release:apk\`, so don't edit it by hand. */\nexport const release = ${JSON.stringify(release, null, 2)};\n`
);
console.log(`Catoza ${release.version} (${release.bytes} bytes) is ready in public${release.file}`);
