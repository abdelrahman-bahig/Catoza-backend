import crypto from "crypto";
import { requireEnv } from "../config.js";
import { bigintReplacer } from "./json.js";

/**
 * Receipts are private. The database stores a plain path; responses carry that path plus an
 * expiry and signature. Clients may send a signed link back, and it is reduced to the path again.
 */
const LINK_TTL_SECONDS = 15 * 60;
const key = crypto.createHmac("sha256", requireEnv("JWT_SECRET")).update("receipt-links").digest();
const RECEIPT_PATH = /(?:^|\/)uploads\/receipts\/([A-Za-z0-9._-]+)(?:\?.*)?$/;

/** Reduces any form of one of our receipt URLs to its stored path. Other URLs are returned as is. */
export function storedReceiptUrl(url: string): string {
  const match = RECEIPT_PATH.exec(url);
  if (match) return `/uploads/receipts/${match[1]}`;
  const publicBase = process.env.R2_PUBLIC_URL?.replace(/\/+$/, "");
  if (publicBase && url.startsWith(`${publicBase}/receipts/`)) {
    return `/uploads${url.slice(publicBase.length).split("?")[0]}`;
  }
  return url;
}

function signature(filename: string, expires: number): string {
  return crypto.createHmac("sha256", key).update(`${filename}\n${expires}`).digest("base64url");
}

export function signReceiptUrl(url: string): string {
  const stored = storedReceiptUrl(url);
  if (!stored.startsWith("/uploads/receipts/")) return url;
  const filename = stored.slice("/uploads/receipts/".length);
  const expires = Math.floor(Date.now() / 1000) + LINK_TTL_SECONDS;
  return `${stored}?exp=${expires}&sig=${signature(filename, expires)}`;
}

export function isValidReceiptLink(filename: string, exp: unknown, sig: unknown): boolean {
  if (typeof exp !== "string" || typeof sig !== "string" || !/^\d{1,12}$/.test(exp)) return false;
  if (Number(exp) < Date.now() / 1000) return false;
  const expected = Buffer.from(signature(filename, Number(exp)));
  const actual = Buffer.from(sig);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/** Applied to every API response: money becomes strings and every receiptUrl becomes a signed link. */
export function responseReplacer(name: string, value: unknown): unknown {
  if (name === "receiptUrl" && typeof value === "string") return signReceiptUrl(value);
  return bigintReplacer(name, value);
}
