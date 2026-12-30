import crypto from "crypto";
import { RequestHandler } from "express";
import { log } from "../lib/log.js";

/** Logs one line per request. The query string is left out because it can hold signed links. */
export const requestLog: RequestHandler = (req, res, next) => {
  const start = performance.now();
  const path = req.originalUrl.split("?")[0];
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
