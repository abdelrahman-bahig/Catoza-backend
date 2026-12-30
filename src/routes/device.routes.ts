import { Router } from "express";
import { z } from "zod";
import { handle } from "../lib/http.js";
import { validate } from "../middleware/validate.js";
import { DeviceService } from "../services/notification.service.js";
import { LANGUAGES } from "../services/notification-texts.js";

export const deviceRouter = Router();

const fcmToken = z.string().min(10).max(4096);
const registerSchema = z.object({
  fcmToken,
  platform: z.enum(["android", "ios", "web"]).default("android"),
  language: z.enum(LANGUAGES).optional(), // left as it was when missing
});

deviceRouter.post(
  "/",
  validate({ body: registerSchema }),
  handle(async (req, res) => {
    const { fcmToken, platform, language } = req.body;
    const { id, created } = await DeviceService.register(req.user!.id, fcmToken, platform, language);
    res.status(created ? 201 : 200).json({ message: created ? "Device registered" : "Device refreshed", id });
  })
);

/** Call on sign-out, so the phone stops receiving this account's notifications. */
deviceRouter.delete(
  "/",
  validate({ body: z.object({ fcmToken }) }),
  handle(async (req, res) => {
    await DeviceService.unregister(req.user!.id, req.body.fcmToken);
    res.json({ message: "Device removed" });
  })
);
