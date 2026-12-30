import jwt from "jsonwebtoken";
import { ApiError } from "../errors.js";

export interface GoogleIdentity {
  /** Google's permanent id for the person. Their email address can change. */
  sub: string;
  email: string;
  name?: string;
  picture?: string;
}

/** Google's photo links end in a size and default to a blurry 96 pixels. */
const PHOTO = /^https:\/\/[a-z0-9]+\.googleusercontent\.com\//;
export const isGooglePhoto = (url: string) => PHOTO.test(url);
const largePhoto = (url: string) => (isGooglePhoto(url) ? url.replace(/=s\d+(-c)?$/, "=s512-c") : url);

const CERTS_URL = "https://www.googleapis.com/oauth2/v1/certs";
let cache: { certs: Record<string, string>; until: number } | null = null;

/** Google's public signing certificates by key id. They rotate, so they are kept only as long as Google says. */
async function certificates(): Promise<Record<string, string>> {
  if (cache && cache.until > Date.now()) return cache.certs;
  const res = await fetch(CERTS_URL, { signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`Google certificates failed with status ${res.status}`);
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 0);
  const certs = (await res.json()) as Record<string, string>;
  cache = { certs, until: Date.now() + maxAge * 1000 };
  return certs;
}

/** Checks that Google issued this ID token, for this app, to someone whose email it has verified. */
export async function verifyGoogleToken(idToken: string): Promise<GoogleIdentity> {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!clientId) throw new ApiError(503, "GOOGLE_NOT_CONFIGURED", "Google sign-in is not set up");

  const invalid = () => ApiError.unauthorized("Google sign-in could not be verified", "INVALID_GOOGLE_TOKEN");
  const kid = jwt.decode(idToken, { complete: true })?.header.kid;
  if (!kid) throw invalid();
  const certs = await certificates();
  if (!Object.hasOwn(certs, kid)) throw invalid();

  let claims: jwt.JwtPayload;
  try {
    claims = jwt.verify(idToken, certs[kid], {
      algorithms: ["RS256"],
      audience: clientId,
      issuer: ["https://accounts.google.com", "accounts.google.com"],
    }) as jwt.JwtPayload;
  } catch {
    throw invalid();
  }
  if (!claims.sub || typeof claims.email !== "string" || claims.email_verified !== true) throw invalid();
  return {
    sub: claims.sub,
    email: claims.email.trim().toLowerCase(),
    name: claims.name,
    picture: typeof claims.picture === "string" ? largePhoto(claims.picture) : undefined,
  };
}
