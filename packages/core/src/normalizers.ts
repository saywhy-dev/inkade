import { z } from "zod";

/**
 * Trims surrounding whitespace and strips all leading `#` characters while preserving casing.
 */
export function stripTagPrefix(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim();
}

/**
 * Normalizes a tag string into a lowercase lookup/deduplication key without leading `#`.
 */
export function normalizeTagKey(raw: string): string {
  return stripTagPrefix(raw).toLowerCase();
}

/**
 * Deduplicates tags case-insensitively (`normalizeTagKey`) while preserving first-seen display casing.
 */
export function deduplicateTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = stripTagPrefix(raw);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/**
 * Parses a comma/Chinese-comma/whitespace/newline delimited tag string into clean,
 * case-insensitively deduplicated tags with leading `#` stripped.
 */
export function parseTagListInput(raw: string): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  return deduplicateTags(raw.split(/[,，\s]+/));
}

export const normalizedTagSchema = z
  .string()
  .trim()
  .transform(stripTagPrefix)
  .pipe(z.string().min(1).max(120));

export const normalizedTagsArraySchema = z
  .array(normalizedTagSchema)
  .transform(deduplicateTags)
  .pipe(z.array(z.string().min(1).max(120)));

/**
 * Parses boolean values and forgiving string literals (`true`/`1`/`yes`, `false`/`0`/`no`).
 * Returns `undefined` when `raw` is not a recognized boolean representation.
 */
export function parseBooleanLike(raw: unknown): boolean | undefined {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes") return true;
    if (lower === "false" || lower === "0" || lower === "no") return false;
  }
  return undefined;
}

export function emptyStringToUndefined(val: unknown): unknown {
  return typeof val === "string" && val.trim().length === 0 ? undefined : val;
}

export const coercedBooleanSchema = z.preprocess((val) => {
  const parsed = parseBooleanLike(val);
  return parsed !== undefined ? parsed : val;
}, z.boolean());
