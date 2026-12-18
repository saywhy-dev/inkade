import { z } from "zod";
import { parseHttpQueryCsvItems } from "../normalizers-pure.ts";

export { parseHttpQueryCsvItems };

/**
 * Server-only HTTP query coercion schemas.
 *
 * These parsers accept raw wire query values (`"true"`, `"50"`, CSV or repeated `tags` arrays)
 * without leaking coercion into strongly typed client query inputs.
 */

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

function coerceHttpQueryPositiveInt(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (trimmed.length === 0) return value;
  const parsed = Number(trimmed);
  return Number.isNaN(parsed) ? value : parsed;
}

export const httpQueryPositiveIntSchema = z.preprocess(
  coerceHttpQueryPositiveInt,
  z.number().int().positive(),
);

export const httpQueryCsvTagsSchema = z.preprocess(
  parseHttpQueryCsvItems,
  z.array(z.string().trim().min(1).max(120)).max(20),
);
