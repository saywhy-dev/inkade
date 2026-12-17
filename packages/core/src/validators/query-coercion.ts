import { z } from "zod";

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

/**
 * Flattens a CSV string or repeated query values into a trimmed string array.
 *
 * An all-empty input yields `[""]` on purpose so the downstream element schema rejects it: a
 * blank `?tags=`/`?entityTypes=` must fail closed instead of silently meaning "no filter".
 */
export function parseHttpQueryCsvItems(value: unknown): unknown {
  if (value === undefined) return undefined;
  const rawItems: readonly unknown[] = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (const item of rawItems) {
    if (typeof item !== "string") return value;
    for (const part of item.split(",")) {
      const trimmed = part.trim();
      if (trimmed.length > 0) out.push(trimmed);
    }
  }
  return out.length > 0 ? out : [""];
}

export const httpQueryCsvTagsSchema = z.preprocess(
  parseHttpQueryCsvItems,
  z.array(z.string().trim().min(1).max(120)).max(20),
);
