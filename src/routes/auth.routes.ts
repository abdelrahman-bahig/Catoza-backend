import { Router } from "express";
import { z } from "zod";
import { handle } from "../lib/http.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../middleware/rate-limit.js";
import { validate } from "../middleware/validate.js";
import * as schemas from "../schemas.js";
import { AuthService } from "../services/auth.service.js";
import { UploadService } from "../services/upload.service.js";

export const authRouter = Router();

const refreshSchema = z.object({ refreshToken: z.string().max(2000) });
const avatarSchema = z.object({
  imageBase64: z.string().min(10, "Base64 image is required"),
  filename: z.string().max(255).optional(),
  contentType: z.enum(["image/jpeg", "image/png", "image/webp"]).optional(),
});

// Mobile carriers put many people behind one address, so the per-address limits are generous
// and guessing at a single account is limited separately.
const registerLimit = rateLimit({ name: "register", max: 30, windowSeconds: 3600, key: (r) => r.ip ?? "" });
const loginLimit = rateLimit({ name: "login", max: 100, windowSeconds: 900, key: (r) => r.ip ?? "" });
const accountLimit = rateLimit({
  name: "login-account",
  max: 10,
  windowSeconds: 900,
  key: (r) => `${r.ip}\n${r.body.email}`,
});

authRouter.post(
  "/register",
  registerLimit,
  validate({ body: schemas.register }),
  handle(async (req, res) => res.status(201).json(await AuthService.register(req.body)))
);

authRouter.post(
  "/login",
  loginLimit,
  validate({ body: schemas.login }),
  accountLimit,
  handle(async (req, res) => res.json(await AuthService.login(req.body)))
);

/** Signs in, or creates the account the first time. */
authRouter.post(
  "/google",
  loginLimit,
  validate({ body: schemas.google }),
  handle(async (req, res) => {
    const { created, ...result } = await AuthService.google(req.body);
    res.status(created ? 201 : 200).json(result);
  })
);

authRouter.post(
  "/refresh",
  validate({ body: refreshSchema }),
  handle(async (req, res) => res.json(await AuthService.refresh(req.body.refreshToken)))
);

authRouter.post(
  "/logout",
  validate({ body: refreshSchema }),
  handle(async (req, res) => {
    await AuthService.logout(req.body.refreshToken);
    res.json({ message: "Logged out successfully" });
  })
);

authRouter.get(
  "/me",
  requireAuth,
  handle(async (req, res) => res.json(await AuthService.getMe(req.user!.id)))
);

authRouter.patch(
  "/me",
  requireAuth,
  validate({ body: schemas.updateProfile }),
  handle(async (req, res) => res.json(await AuthService.updateProfile(req.user!.id, req.body)))
);

authRouter.post(
  "/me/avatar",
  requireAuth,
  validate({ body: avatarSchema }),
  handle(async (req, res) => {
    const { imageBase64, ...options } = req.body;
    const upload = await UploadService.saveImage({ ...options, base64Data: imageBase64, type: "avatars" });
    const user = await AuthService.updateProfile(req.user!.id, { avatarUrl: upload.url });
    res.status(201).json({ user, upload });
  })
);
