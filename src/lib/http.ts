import { Request, RequestHandler, Response, Router } from "express";
import { ApiError } from "../errors.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Wraps an async handler so rejections reach the error handler. */
export function handle(fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}

/** Rejects malformed ids with a 400 before they reach the database. */
export function uuidParams(router: Router, ...names: string[]) {
  for (const name of names) {
    router.param(name, (_req, _res, next, value: string) => {
      next(UUID.test(value) ? undefined : ApiError.badRequest(`Invalid ${name}`, "INVALID_ID"));
    });
  }
}

/** Optional Idempotency-Key header: a UUID the client reuses when retrying a create. */
export function idempotencyKey(req: Request): string | undefined {
  const key = req.get("idempotency-key");
  if (key === undefined) return undefined;
  if (!UUID.test(key)) {
    throw ApiError.badRequest("Idempotency-Key must be a UUID", "INVALID_IDEMPOTENCY_KEY");
  }
  return key.toLowerCase();
}
