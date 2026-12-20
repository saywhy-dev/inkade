import { z } from "zod";

import {
  deduplicateTags,
  parseBooleanLike,
  stripTagPrefix,
} from "./normalizers-pure.ts";

export * from "./normalizers-pure.ts";

export const normalizedTagSchema = z
  .string()
  .trim()
  .transform(stripTagPrefix)
  .pipe(z.string().min(1).max(120));

export const normalizedTagsArraySchema = z
  .array(normalizedTagSchema)
  .transform(deduplicateTags)
  .pipe(z.array(z.string().min(1).max(120)));

export const coercedBooleanSchema = z.preprocess((val) => {
  const parsed = parseBooleanLike(val);
  return parsed !== undefined ? parsed : val;
}, z.boolean());

function coerceHttpQueryBoolean(value: unknown): unknown {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
  }
  return value;
}

export const httpQueryBooleanSchema = z.preprocess(
  coerceHttpQueryBoolean,
  z.boolean(),
);
