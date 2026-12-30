import { Request } from "express";

export type Language = "en" | "ar";

/** The language for a public page: the one asked for with ?lang=, or else the browser's. */
export function languageOf(req: Request): Language {
  if (req.query.lang === "ar" || req.query.lang === "en") return req.query.lang;
  return req.acceptsLanguages("en", "ar") === "ar" ? "ar" : "en";
}
