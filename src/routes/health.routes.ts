import { Router } from "express";
import { ApiError } from "../errors.js";
import { handle } from "../lib/http.js";
import { HealthService, SERVICE_NAMES, ServiceName } from "../services/health.service.js";

export const healthRouter = Router();

/** Everything at once. 503 only when the API can't work at all; other failures report "degraded". */
healthRouter.get(
  "/",
  handle(async (_req, res) => {
    const services = await HealthService.checkAll();
    const healthy = Object.values(services).every((s) => s.status !== "error");
    const usable = services.database.status === "ok" && services.schema.status === "ok";
    res.status(usable ? 200 : 503).json({
      status: healthy ? "healthy" : "degraded",
      database: services.database, // kept for clients that read it from here
      services,
      version: "1.0.0",
      minSupportedAppVersion: "1.0.0",
      timestamp: new Date().toISOString(),
    });
  })
);

/** One service, with 503 when it is down, so a monitor can alert on each separately. */
healthRouter.get(
  "/:service",
  handle(async (req, res) => {
    const service = req.params.service as ServiceName;
    if (!SERVICE_NAMES.includes(service)) {
      throw ApiError.notFound(`Unknown service. Use one of: ${SERVICE_NAMES.join(", ")}`);
    }
    const result = await HealthService.check(service);
    res.status(result.status === "error" ? 503 : 200).json({ service, ...result });
  })
);
