import { Router } from "express";
import { pool } from "../db/index.js";
import { errorFields, log } from "../lib/log.js";

export const healthRouter = Router();

healthRouter.get("/", async (_req, res) => {
  let dbStatus = "ok";
  let latencyMs = 0;

  try {
    const start = Date.now();
    await pool.query("SELECT 1");
    latencyMs = Date.now() - start;
  } catch (err) {
    // Details stay in the log: driver messages can name hosts and users.
    dbStatus = "error";
    log("error", "health check failed", errorFields(err));
  }

  res.setHeader("Cache-Control", "no-store");
  res.status(dbStatus === "ok" ? 200 : 503).json({
    status: dbStatus === "ok" ? "healthy" : "degraded",
    database: {
      status: dbStatus,
      latencyMs,
    },
    version: "1.0.0",
    minSupportedAppVersion: "1.0.0",
    timestamp: new Date().toISOString(),
  });
});
