import crypto from "crypto";
import { RequestHandler } from "express";
import { log } from "../lib/log.js";

/** Logs one line per request. Signed links in the query string and invite codes are left out. */
export const requestLog: RequestHandler = (req, res, next) => {
  const start = performance.now();
  const path = req.originalUrl.split("?")[0].replace(/^(\/join\/).+/i, "$1:code");
  req.id = crypto.randomUUID();
  res.setHeader("X-Request-Id", req.id);
  res.on("finish", () => {
    log(res.statusCode >= 500 ? "error" : "info", "request", {
      requestId: req.id,
      method: req.method,
      path,
      status: res.statusCode,
      ms: Math.round(performance.now() - start),
      userId: req.user?.id,
    });
  });
  next();
};
