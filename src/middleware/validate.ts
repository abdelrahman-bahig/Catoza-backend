import { RequestHandler } from "express";
import { ZodType } from "zod";

export function validate(schema: { body?: ZodType; query?: ZodType }): RequestHandler {
  return async (req, _res, next) => {
    try {
      if (schema.body) req.body = await schema.body.parseAsync(req.body ?? {});
      if (schema.query) req.query = (await schema.query.parseAsync(req.query)) as typeof req.query;
      next();
    } catch (error) {
      next(error);
    }
  };
}
