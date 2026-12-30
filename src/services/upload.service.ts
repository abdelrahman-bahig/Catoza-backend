import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { intEnv, isProduction } from "../config.js";
import { ApiError } from "../errors.js";
import { signReceiptUrl } from "../lib/receipt-links.js";
import { errorFields, log } from "../lib/log.js";

// Base64 adds a third, and Vercel rejects request bodies over 4.5 MB.
const MAX_BYTES = Math.min(intEnv("RECEIPT_MAX_BYTES", 524_288), 3_000_000);
const MAX_LABEL = MAX_BYTES === 524_288 ? "500 KB" : `${Math.floor(MAX_BYTES / 1024)} KB`;

/** Room for a base64 image of the maximum size plus the other fields. */
export const UPLOAD_BODY_LIMIT = Math.ceil((MAX_BYTES * 4) / 3) + 10_000;

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};
const ALLOWED_MIME_TYPES = Object.keys(EXTENSIONS);

export type UploadType = "receipts" | "avatars";

/** The image type according to the file's own bytes, whatever the client claims. */
function sniffImageType(buffer: Buffer): string | null {
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** Safe because the extension always comes from newKey, never from the client. */
export function contentTypeOf(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return Object.entries(EXTENSIONS).find(([, e]) => e === ext)?.[0] ?? "application/octet-stream";
}

/** An unguessable key that ends in the extension matching the content type. */
function newKey(type: UploadType, contentType: string, filename?: string): string {
  const stem = path
    .parse(path.basename(filename ?? "photo"))
    .name.replace(/[^a-zA-Z0-9-]/g, "_")
    .slice(0, 60);
  return `${type}/${crypto.randomBytes(16).toString("hex")}-${stem || "photo"}${EXTENSIONS[contentType]}`;
}

export function localUploadPath(fileKey: string): string {
  return path.join(process.env.UPLOADS_DIR || path.join(process.cwd(), "uploads"), fileKey);
}

function storageUnavailable() {
  return new ApiError(503, "STORAGE_UNAVAILABLE", "File storage is unavailable. Try again later.");
}

export interface UploadResult {
  url: string;
  fileKey: string;
  sizeBytes: number;
  contentType: string;
}

export interface R2Config {
  endpoint: string;
  bucket: string;
  accountId?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicUrl?: string;
}

let cachedS3Client: S3Client | null = null;
let lastS3ClientKey = "";

export class UploadService {
  /**
   * Resolve Cloudflare R2 configuration from environment variables.
   * Supports R2_URL (e.g. https://002a043468f0003307e86563ada4b83e.r2.cloudflarestorage.com/catoza)
   * or explicit individual env vars.
   */
  static getR2Config(): R2Config {
    let endpoint = process.env.R2_ENDPOINT;
    let bucket = process.env.R2_BUCKET;
    let accountId = process.env.R2_ACCOUNT_ID;

    const r2Url = process.env.R2_URL;
    if (r2Url && r2Url.trim() && r2Url !== "undefined") {
      try {
        const parsed = new URL(r2Url);
        endpoint = `${parsed.protocol}//${parsed.host}`;
        const pathPart = parsed.pathname.replace(/^\/+/, "").split("/")[0];
        if (pathPart) {
          bucket = bucket || pathPart;
        }
        const match = parsed.host.match(/^([a-f0-9]+)\.r2\.cloudflarestorage\.com$/i);
        if (match) {
          accountId = accountId || match[1];
        }
      } catch (err) {
        log("warn", "R2_URL is not a valid URL", errorFields(err));
      }
    }

    if (!endpoint && accountId) {
      endpoint = `https://${accountId}.r2.cloudflarestorage.com`;
    }

    return {
      endpoint: endpoint || "https://002a043468f0003307e86563ada4b83e.r2.cloudflarestorage.com",
      bucket: bucket || "catoza",
      accountId: accountId || "002a043468f0003307e86563ada4b83e",
      accessKeyId: process.env.R2_ACCESS_KEY_ID || "",
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || "",
      publicUrl: process.env.R2_PUBLIC_URL || "",
    };
  }

  /**
   * Instantiate or return cached S3Client configured for Cloudflare R2.
   * Uses forcePathStyle: true so that S3 endpoints like:
   * https://<account_id>.r2.cloudflarestorage.com/<bucket>/<key> work as expected.
   */
  static getS3Client(): S3Client | null {
    const config = this.getR2Config();
    if (!config.accessKeyId || !config.secretAccessKey) {
      cachedS3Client = null;
      lastS3ClientKey = "";
      return null;
    }

    const clientKey = `${config.endpoint}:${config.accessKeyId}`;
    if (cachedS3Client && lastS3ClientKey === clientKey) {
      return cachedS3Client;
    }

    cachedS3Client = new S3Client({
      region: "auto",
      // By default the SDK signs a checksum of an empty body into upload URLs, which breaks real uploads.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      endpoint: config.endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
    lastS3ClientKey = clientKey;

    return cachedS3Client;
  }

  /** URL for a stored file: a signed, expiring link for receipts and a public one for avatars. */
  static resolveUrl(fileKey: string): string {
    if (fileKey.startsWith("receipts/")) return signReceiptUrl(`/uploads/${fileKey}`);
    const { publicUrl } = this.getR2Config();
    return publicUrl ? `${publicUrl.replace(/\/+$/, "")}/${fileKey}` : `/uploads/${fileKey}`;
  }

  /** Stores a base64 image in R2, or on local disk during development when R2 isn't configured. */
  static async saveImage(options: {
    base64Data: string;
    type: UploadType;
    filename?: string;
    contentType?: string;
  }): Promise<UploadResult> {
    const dataUrl = /^data:([a-z0-9]+\/[a-z0-9.+-]+);base64,/i.exec(options.base64Data);
    const declared = dataUrl?.[1] ?? options.contentType;
    if (declared && !ALLOWED_MIME_TYPES.includes(declared)) {
      throw ApiError.badRequest(
        `Invalid image type '${declared}'. Only JPEG, PNG, and WebP are allowed.`,
        "INVALID_FILE_TYPE"
      );
    }

    const buffer = Buffer.from(options.base64Data.slice(dataUrl?.[0].length ?? 0), "base64");
    if (buffer.length === 0) throw ApiError.badRequest("Image data is empty", "EMPTY_PAYLOAD");
    if (buffer.length > MAX_BYTES) {
      throw ApiError.badRequest(
        `Image size (${buffer.length} bytes) exceeds the ${MAX_LABEL} limit. Compress the photo before uploading.`,
        "FILE_TOO_LARGE"
      );
    }
    const contentType = sniffImageType(buffer);
    if (!contentType) {
      throw ApiError.badRequest("The file is not a JPEG, PNG or WebP image", "INVALID_FILE_TYPE");
    }

    const fileKey = newKey(options.type, contentType, options.filename);
    const s3 = this.getS3Client();
    if (s3) {
      try {
        await s3.send(
          new PutObjectCommand({
            Bucket: this.getR2Config().bucket,
            Key: fileKey,
            Body: buffer,
            ContentType: contentType,
          })
        );
      } catch (err) {
        // Reported, not hidden behind local disk: on Vercel that file would vanish.
        log("error", "R2 upload failed", errorFields(err));
        throw storageUnavailable();
      }
    } else if (isProduction) {
      log("error", "R2 credentials are not configured");
      throw storageUnavailable();
    } else {
      const localPath = localUploadPath(fileKey);
      await fs.promises.mkdir(path.dirname(localPath), { recursive: true });
      await fs.promises.writeFile(localPath, buffer);
    }

    return { url: this.resolveUrl(fileKey), fileKey, sizeBytes: buffer.length, contentType };
  }

  /**
   * Creates a pre-signed PUT URL. The size and type are part of the signature, so storage
   * refuses an upload that doesn't match what was declared here.
   */
  static async getUploadMetadata(options: {
    type: UploadType;
    filename?: string;
    contentType?: string;
    sizeBytes: number;
  }) {
    const contentType = options.contentType ?? "image/jpeg";
    if (options.sizeBytes > MAX_BYTES) {
      throw ApiError.badRequest(
        `File size exceeds ${MAX_LABEL} limit (${options.sizeBytes} bytes)`,
        "FILE_TOO_LARGE"
      );
    }
    if (!ALLOWED_MIME_TYPES.includes(contentType)) {
      throw ApiError.badRequest(
        `Only JPEG, PNG, and WebP are accepted (received: ${contentType})`,
        "INVALID_FILE_TYPE"
      );
    }

    const s3 = this.getS3Client();
    if (!s3) {
      throw new ApiError(
        503,
        "STORAGE_UNAVAILABLE",
        "Signed uploads need R2 credentials. Without them, use /uploads/direct."
      );
    }
    const fileKey = newKey(options.type, contentType, options.filename);
    const command = new PutObjectCommand({
      Bucket: this.getR2Config().bucket,
      Key: fileKey,
      ContentType: contentType,
      ContentLength: options.sizeBytes,
    });
    return {
      uploadUrl: await getSignedUrl(s3, command, {
        expiresIn: 600,
        signableHeaders: new Set(["content-type", "content-length", "host"]),
      }),
      fileKey,
      publicUrl: this.resolveUrl(fileKey),
      maxSizeBytes: MAX_BYTES,
      allowedTypes: ALLOWED_MIME_TYPES,
    };
  }

  /** A short-lived R2 download URL, or null when files are on local disk. */
  static async getDownloadUrl(fileKey: string): Promise<string | null> {
    const s3 = this.getS3Client();
    if (!s3) return null;
    return getSignedUrl(
      s3,
      new GetObjectCommand({
        Bucket: this.getR2Config().bucket,
        Key: fileKey,
        ResponseContentType: contentTypeOf(fileKey),
      }),
      { expiresIn: 300 }
    );
  }

  /**
   * Retrieve a file stream from Cloudflare R2 (or null if not found or R2 not configured).
   */
  static async getFile(fileKey: string): Promise<{
    stream: Readable;
    contentType?: string;
    contentLength?: number;
  } | null> {
    const s3 = this.getS3Client();
    const r2Config = this.getR2Config();

    if (!s3 || !r2Config.bucket) {
      return null;
    }

    try {
      const response = await s3.send(
        new GetObjectCommand({
          Bucket: r2Config.bucket,
          Key: fileKey,
        })
      );

      return {
        stream: response.Body as Readable,
        contentType: response.ContentType,
        contentLength: response.ContentLength,
      };
    } catch (err) {
      if ((err as Error).name === "NoSuchKey") return null;
      log("error", "R2 download failed", errorFields(err));
      throw storageUnavailable();
    }
  }

  /**
   * Delete a file from Cloudflare R2 and/or local storage.
   */
  static async deleteFile(fileKey: string): Promise<boolean> {
    let deleted = false;
    const s3 = this.getS3Client();
    const r2Config = this.getR2Config();

    if (s3 && r2Config.bucket) {
      try {
        await s3.send(
          new DeleteObjectCommand({
            Bucket: r2Config.bucket,
            Key: fileKey,
          })
        );
        deleted = true;
      } catch (err) {
        log("error", "R2 delete failed", { fileKey, ...errorFields(err) });
      }
    }

    const localFilePath = localUploadPath(fileKey);
    if (fs.existsSync(localFilePath)) {
      try {
        await fs.promises.unlink(localFilePath);
        deleted = true;
      } catch {
        // ignore
      }
    }

    return deleted;
  }
}
