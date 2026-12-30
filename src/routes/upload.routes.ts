import { Router } from "express";
import fs from "fs";
import { pipeline } from "stream/promises";
import { z } from "zod";
import { ApiError } from "../errors.js";
import { handle } from "../lib/http.js";
import { isValidReceiptLink } from "../lib/receipt-links.js";
import { requireAuth } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { contentTypeOf, localUploadPath, UploadService, UploadType } from "../services/upload.service.js";

export const uploadRouter = Router();

const imageType = z.enum(["image/jpeg", "image/png", "image/webp"]);
const filename = z.string().max(255).optional();

const metadataSchema = z.object({
  filename,
  contentType: z.string().optional(),
  sizeBytes: z.number().int().positive(),
});

const directUploadSchema = z.object({
  imageBase64: z.string().min(10, "Base64 image data is required"),
  type: z.enum(["receipts", "avatars"]).default("receipts"),
  filename,
  contentType: imageType.optional(),
});

/** Returns a pre-signed R2 upload URL. */
const signUpload = (type: UploadType) =>
  handle(async (req, res) => res.json(await UploadService.getUploadMetadata({ ...req.body, type })));

uploadRouter.post("/receipt", requireAuth, validate({ body: metadataSchema }), signUpload("receipts"));
uploadRouter.post("/avatar", requireAuth, validate({ body: metadataSchema }), signUpload("avatars"));

/** Accepts a base64 photo and stores it. */
uploadRouter.post(
  "/direct",
  requireAuth,
  validate({ body: directUploadSchema }),
  handle(async (req, res) => {
    const { imageBase64, ...options } = req.body;
    res.status(201).json(await UploadService.saveImage({ ...options, base64Data: imageBase64 }));
  })
);

/** Serves stored images. Avatars are public; receipts need the signed link from an API response. */
uploadRouter.get(
  "/:type/:filename",
  handle(async (req, res) => {
    const { type, filename } = req.params as { type: string; filename: string };
    if ((type !== "receipts" && type !== "avatars") || !/^[A-Za-z0-9._-]+$/.test(filename)) {
      throw ApiError.notFound("File not found");
    }
    if (type === "receipts" && !isValidReceiptLink(filename, req.query.exp, req.query.sig)) {
      throw ApiError.forbidden("This link is invalid or has expired", "INVALID_LINK");
    }

    const fileKey = `${type}/${filename}`;
    if (type === "receipts") {
      const downloadUrl = await UploadService.getDownloadUrl(fileKey);
      if (downloadUrl) return res.redirect(302, downloadUrl);
    }

    const cacheControl = type === "avatars" ? "public, max-age=31536000, immutable" : "private, no-store";
    const stored = await UploadService.getFile(fileKey);
    const localPath = localUploadPath(fileKey);
    if (!stored && !fs.existsSync(localPath)) throw ApiError.notFound("File not found");

    res.setHeader("Cache-Control", cacheControl);
    res.setHeader("Content-Type", contentTypeOf(filename));
    if (stored?.contentLength) res.setHeader("Content-Length", stored.contentLength);
    await pipeline(stored?.stream ?? fs.createReadStream(localPath), res);
  })
);
