/**
 * Zod-free string/tag normalizers shared by boundary schemas and lightweight clients.
 */

/** Trims surrounding whitespace and strips all leading `#` characters while preserving casing. */
export function stripTagPrefix(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim();
}

/** Normalizes a tag string into a lowercase lookup/deduplication key without leading `#`. */
export function normalizeTagKey(raw: string): string {
  return stripTagPrefix(raw).toLowerCase();
}

/** Deduplicates tags case-insensitively while preserving first-seen display casing. */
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

/** Parses a delimited tag string into clean, deduplicated tags with leading `#` stripped. */
export function parseTagListInput(raw: string): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  return deduplicateTags(raw.split(/[,，\s]+/));
}

/** Parses boolean values and forgiving string literals into a boolean or `undefined`. */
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

/**
 * Flattens a CSV string or repeated query values into a trimmed string array.
 *
 * An all-empty input yields `[""]` on purpose so the downstream element schema rejects it: a
 * blank `?tags=`/`?entityTypes=`/`?allowedTrustTiers=` must fail closed instead of silently
 * meaning "no filter".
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
