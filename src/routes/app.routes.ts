import { Router } from "express";
import { release } from "../release.js";

export const appRouter = Router();

/** The newest app version. Public, because an outdated app must be able to update before signing in. */
appRouter.get("/latest", (_req, res) => {
  const { version, versionCode, minVersionCode, file, bytes, sha256 } = release;
  res.json({ version, versionCode, minVersionCode, url: file, bytes, sha256 });
});
