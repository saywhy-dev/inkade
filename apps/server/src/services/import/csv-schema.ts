import {
  PROPERTY_FIELD_TYPES,
  PROPERTY_KEY_REGEX,
  type PropertyFieldDefinition,
  type PropertyFieldType,
} from "@inkade/core";

export function sanitizePropertyKey(rawHeader: string, idx: number): string {
  const cleaned = rawHeader
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[^a-z_]+/, "")
    .replace(/^_+|_+$/g, "");
  if (cleaned && PROPERTY_KEY_REGEX.test(cleaned)) {
    return cleaned.slice(0, 64);
  }
  return `col_${idx + 1}`;
}

/**
 * Infers a Space property schema from a CSV/table header row plus its data rows: keys are
 * slugified headers (first column is treated as the title) and each column's type comes from its
 * non-empty samples.
 */
export function inferCsvPropertySchema(
  headers: readonly string[],
  rows: readonly Record<string, string>[],
): {
  readonly fields: PropertyFieldDefinition[];
  readonly keyByHeader: Map<string, string>;
} {
  const keyByHeader = new Map<string, string>();
  const usedKeys = new Set<string>();
  const fields: PropertyFieldDefinition[] = [];

  headers.forEach((header, idx) => {
    const trimmed = header.trim();
    if (!trimmed) return;
    let key = sanitizePropertyKey(trimmed, idx);
    while (usedKeys.has(key)) {
      key = `${key}_${idx + 1}`.slice(0, 64);
    }
    usedKeys.add(key);
    keyByHeader.set(trimmed, key);

    if (idx === 0) return; // First column is typically Title/Name

    const samples = rows.map((r) => (r[header] ?? "").trim()).filter((v) => v.length > 0);
    const inferred = inferColumnType(samples, rows.length);
    fields.push({
      key,
      label: trimmed.slice(0, 80),
      type: inferred.type,
      options: inferred.options,
      showInTable: true,
      showInCard: true,
      requiredByAgent: false,
    });
  });

  return { fields, keyByHeader };
}

function inferColumnType(
  samples: readonly string[],
  rowCount: number,
): {
  readonly type: PropertyFieldType;
  readonly options: Array<{ value: string; label: string }>;
} {
  const none = { type: "text" as PropertyFieldType, options: [] };
  if (samples.length === 0) return none;
  if (samples.every((v) => /^(true|false|yes|no|是|否)$/i.test(v))) {
    return { type: PROPERTY_FIELD_TYPES.byKey.Checkbox, options: [] };
  }
  if (samples.every((v) => /^-?\d+(?:\.\d+)?$/.test(v))) {
    return { type: PROPERTY_FIELD_TYPES.byKey.Number, options: [] };
  }
  if (samples.every((v) => /^\d{4}-\d{2}-\d{2}/.test(v))) {
    return { type: PROPERTY_FIELD_TYPES.byKey.Date, options: [] };
  }
  if (samples.every((v) => /^https?:\/\/\S+$/i.test(v))) {
    return { type: PROPERTY_FIELD_TYPES.byKey.Url, options: [] };
  }
  if (samples.some((v) => v.includes(","))) {
    const distinct = [
      ...new Set(
        samples.flatMap((v) =>
          v
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean),
        ),
      ),
    ];
    if (distinct.length > 0 && distinct.length <= 20) {
      return {
        type: PROPERTY_FIELD_TYPES.byKey.MultiSelect,
        options: distinct.map((v) => ({ value: v, label: v })),
      };
    }
    return none;
  }
  const distinct = [...new Set(samples)];
  if (distinct.length > 0 && distinct.length <= 12 && rowCount >= 2) {
    return { type: PROPERTY_FIELD_TYPES.byKey.Select, options: distinct.map((v) => ({ value: v, label: v })) };
  }
  return none;
}

/** Coerces one CSV cell into the value shape its inferred property type expects. */
export function coerceCsvCellValue(raw: string, type: PropertyFieldType): unknown {
  const val = raw.trim();
  if (!val) return undefined;
  switch (type) {
    case PROPERTY_FIELD_TYPES.byKey.Checkbox:
      return /^(true|yes|是|1)$/i.test(val);
    case PROPERTY_FIELD_TYPES.byKey.Number: {
      const n = Number(val);
      return Number.isFinite(n) ? n : val;
    }
    case PROPERTY_FIELD_TYPES.byKey.MultiSelect:
      return val
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    case PROPERTY_FIELD_TYPES.byKey.Date: {
      const match = /^(\d{4}-\d{2}-\d{2})/.exec(val);
      return match?.[1] ?? val;
    }
    default:
      return val;
  }
}
