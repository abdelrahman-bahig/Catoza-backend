import express from "express";
import cors from "cors";
import path from "path";
import { errorHandler, ApiError } from "./errors.js";
import { appRouter } from "./routes/app.routes.js";
import { authRouter } from "./routes/auth.routes.js";
import { householdRouter } from "./routes/household.routes.js";
import { expenseRouter } from "./routes/expense.routes.js";
import { balanceRouter } from "./routes/balance.routes.js";
import { settlementRouter } from "./routes/settlement.routes.js";
import { householdLifeRouter } from "./routes/household-life.routes.js";
import { syncRouter } from "./routes/sync.routes.js";
import { deviceRouter } from "./routes/device.routes.js";
import { uploadRouter } from "./routes/upload.routes.js";
import { healthRouter } from "./routes/health.routes.js";
import { inviteRouter } from "./routes/invite.routes.js";
import { landingRouter } from "./routes/landing.routes.js";
import { internalRouter } from "./routes/internal.routes.js";
import { corsOrigins, onVercel } from "./config.js";
import { responseReplacer } from "./lib/receipt-links.js";
import { requireAuth } from "./middleware/auth.js";
import { requestLog } from "./middleware/request-log.js";
import { UPLOAD_BODY_LIMIT } from "./services/upload.service.js";

export const app = express();

app.disable("x-powered-by");
// Vercel's proxy sets X-Forwarded-For itself. Anywhere else a client could forge it.
app.set("trust proxy", onVercel || process.env.TRUST_PROXY === "1" ? 1 : false);
app.set("json replacer", responseReplacer);

app.use(requestLog);
app.use(cors({ origin: corsOrigins.length > 0 ? corsOrigins : false }));
app.use((_req, res, next) => {
  // Spec: Cache nothing sensitive at the edge
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});
// Only the image endpoints accept large bodies.
app.use(["/api/v1/uploads/direct", "/api/v1/auth/me/avatar"], express.json({ limit: UPLOAD_BODY_LIMIT }));
app.use(express.json({ limit: "1mb" }));

// API Routes mounted under /api/v1
const v1Router = express.Router();

// These handle their own access, so they come before the sign-in requirement.
v1Router.use("/health", healthRouter);
v1Router.use("/app", appRouter);
v1Router.use("/auth", authRouter);
v1Router.use("/uploads", uploadRouter);
v1Router.use("/internal", internalRouter);

v1Router.use(requireAuth);
v1Router.use("/households", householdRouter);
v1Router.use("/", expenseRouter);
v1Router.use("/", balanceRouter);
v1Router.use("/", settlementRouter);
v1Router.use("/", householdLifeRouter);
v1Router.use("/sync", syncRouter);
v1Router.use("/devices", deviceRouter);

app.use("/api/v1", v1Router);

// Same checks without the API prefix
app.use("/health", healthRouter);

app.use(landingRouter);
app.use(inviteRouter);

// Camera Capture PWA interface for snapping receipts & profile photos
app.get("/camera", (_req, res) => {
  res.sendFile(path.join(process.cwd(), "public", "camera.html"));
});

// Stored image paths start with /uploads
app.use("/uploads", uploadRouter);
app.use(express.static(path.join(process.cwd(), "public")));

// 404 handler
app.use((_req, _res, next) => {
  next(ApiError.notFound("API endpoint not found"));
});

// Global Error Handler
app.use(errorHandler);

export default app;

