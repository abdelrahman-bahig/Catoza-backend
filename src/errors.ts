import { Request, Response, NextFunction } from "express";
import { z, ZodError } from "zod";
import { DomainError } from "./domain/index.js";
import { errorFields, log } from "./lib/log.js";

export class ApiError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = "ApiError";
  }

  static badRequest(message: string, code = "BAD_REQUEST", details?: unknown) {
    return new ApiError(400, code, message, details);
  }

  static unauthorized(message = "Unauthorized", code = "UNAUTHORIZED") {
    return new ApiError(401, code, message);
  }

  static forbidden(message = "Forbidden", code = "FORBIDDEN") {
    return new ApiError(403, code, message);
  }

  static notFound(message = "Resource not found", code = "NOT_FOUND") {
    return new ApiError(404, code, message);
  }

  static conflict(message: string, code = "CONFLICT", details?: unknown) {
    return new ApiError(409, code, message, details);
  }

  static internal(message = "Internal server error", code = "INTERNAL_ERROR") {
    return new ApiError(500, code, message);
  }
}

/** Maps anything thrown while handling a request to a client-safe error, or null if unexpected. */
export function toApiError(err: unknown): ApiError | null {
  if (err instanceof ApiError) return err;
  if (err instanceof DomainError) return ApiError.badRequest(err.message, err.code);
  if (err instanceof ZodError) {
    return ApiError.badRequest("Invalid input data", "VALIDATION_ERROR", z.flattenError(err));
  }
  // Raised by express.json() for malformed or oversized bodies.
  const http = err as { type?: string; status?: number };
  if (http?.type === "entity.too.large") {
    return new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
  }
  if (typeof http?.type === "string" && http.status && http.status >= 400 && http.status < 500) {
    return new ApiError(http.status, "BAD_REQUEST", "Malformed request body");
  }
  return null;
}

export function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(err);

  const known = toApiError(err);
  if (known) {
    return res.status(known.statusCode).json({
      code: known.code,
      message: known.message,
      details: known.details,
    });
  }

  log("error", "unhandled error", { requestId: req.id, ...errorFields(err) });
  return res.status(500).json({
    code: "INTERNAL_SERVER_ERROR",
    message: "An unexpected error occurred",
    requestId: req.id,
  });
}
