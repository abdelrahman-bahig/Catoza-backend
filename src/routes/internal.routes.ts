import { Router } from "express";
import { handle } from "../lib/http.js";
import { requireCronSecret } from "../middleware/auth.js";
import { InternalService } from "../services/internal.service.js";

export const internalRouter = Router();

internalRouter.use(requireCronSecret);

const daily = handle(async (_req, res) => {
  const results = await InternalService.runDailySweep();
  res.json({ success: true, timestamp: new Date().toISOString(), results });
});

internalRouter.get("/cron/daily", daily); // Vercel Cron sends GET
internalRouter.post("/cron/daily", daily);
