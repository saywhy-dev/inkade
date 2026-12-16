import { isValidDailyDate } from "./ids-pure.ts";
import { parseBooleanLike } from "./normalizers-pure.ts";
import type {
  PropertyFieldDefinition,
  PropertyFieldType,
  PropertySchemaValidationResult,
  PropertyValidationIssue,
} from "./types/property-schema.ts";

const ISO_DATE_PREFIX_REGEX = /^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/;

export function isValidHttpOrAttachmentUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.startsWith("/api/v1/attachments/")) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

export function isEmptyPropertyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

export function isValidPropertyDateString(trimmed: string): boolean {
  const match = ISO_DATE_PREFIX_REGEX.exec(trimmed);
  if (!match?.[1] || !isValidDailyDate(match[1])) {
    return false;
  }
  if (trimmed.length === 10) {
    return true;
  }
  return Number.isFinite(Date.parse(trimmed));
}

interface FieldValidatorContext {
  readonly field: PropertyFieldDefinition;
  readonly rawVal: unknown;
  readonly normalizedProperties: Record<string, unknown>;
  readonly errors: PropertyValidationIssue[];
  readonly warnings: PropertyValidationIssue[];
}

type FieldValidator = (ctx: FieldValidatorContext) => void;

export function matchFieldOption(field: PropertyFieldDefinition, value: string) {
  const needle = value.toLowerCase();
  return field.options.find(
    (opt) => opt.value.toLowerCase() === needle || opt.label.toLowerCase() === needle,
  );
}

const PROPERTY_FIELD_VALIDATORS: Readonly<Record<PropertyFieldType, FieldValidator>> = {
  text: ({ field, rawVal, normalizedProperties, errors }) => {
    if (typeof rawVal === "string") {
      normalizedProperties[field.key] = rawVal.trim();
    } else if (typeof rawVal === "number" || typeof rawVal === "boolean") {
      normalizedProperties[field.key] = String(rawVal);
    } else {
      errors.push({
        key: field.key,
        code: "invalid_type",
        message: `Field "${field.key}" expects text`,
      });
    }
  },
  number: ({ field, rawVal, normalizedProperties, errors }) => {
    const parsed =
      typeof rawVal === "number"
        ? rawVal
        : typeof rawVal === "string"
          ? Number(rawVal.trim())
          : Number.NaN;
    if (!Number.isFinite(parsed)) {
      errors.push({
        key: field.key,
        code: "invalid_type",
        message: `Field "${field.key}" expects a finite number`,
      });
      return;
    }
    normalizedProperties[field.key] = parsed;
  },
  checkbox: ({ field, rawVal, normalizedProperties, errors }) => {
    const parsed = parseBooleanLike(rawVal);
    if (parsed === undefined) {
      errors.push({
        key: field.key,
        code: "invalid_type",
        message: `Field "${field.key}" expects a boolean checkbox value`,
      });
      return;
    }
    normalizedProperties[field.key] = parsed;
  },
  date: ({ field, rawVal, normalizedProperties, errors }) => {
    if (typeof rawVal !== "string") {
      errors.push({
        key: field.key,
        code: "invalid_date",
        message: `Field "${field.key}" expects a YYYY-MM-DD or ISO date string`,
      });
      return;
    }
    const trimmed = rawVal.trim();
    if (!isValidPropertyDateString(trimmed)) {
      errors.push({
        key: field.key,
        code: "invalid_date",
        message: `Field "${field.key}" has invalid date "${trimmed}"`,
      });
      return;
    }
    normalizedProperties[field.key] = trimmed;
  },
  url: ({ field, rawVal, normalizedProperties, errors }) => {
    if (typeof rawVal !== "string" || !isValidHttpOrAttachmentUrl(rawVal)) {
      errors.push({
        key: field.key,
        code: "invalid_url",
        message: `Field "${field.key}" expects a valid http(s) URL`,
      });
      return;
    }
    normalizedProperties[field.key] = rawVal.trim();
  },
  select: ({ field, rawVal, normalizedProperties, errors, warnings }) => {
    if (typeof rawVal !== "string") {
      errors.push({
        key: field.key,
        code: "invalid_type",
        message: `Field "${field.key}" expects a single select string value`,
      });
      return;
    }
    const trimmed = rawVal.trim();
    const matched = matchFieldOption(field, trimmed);
    normalizedProperties[field.key] = matched ? matched.value : trimmed;
    if (field.options.length > 0 && !matched) {
      warnings.push({
        key: field.key,
        code: "unknown_option",
        message: `Option "${trimmed}" is not in schema options for "${field.key}": [${field.options
          .map((o) => o.value)
          .join(", ")}]`,
      });
    }
  },
  multi_select: ({ field, rawVal, normalizedProperties, errors, warnings }) => {
    let items: string[];
    if (Array.isArray(rawVal)) {
      if (!rawVal.every((v) => typeof v === "string")) {
        errors.push({
          key: field.key,
          code: "invalid_type",
          message: `Field "${field.key}" expects an array of strings`,
        });
        return;
      }
      items = rawVal.map((v) => v.trim()).filter(Boolean);
    } else if (typeof rawVal === "string") {
      items = rawVal
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
    } else {
      errors.push({
        key: field.key,
        code: "invalid_type",
        message: `Field "${field.key}" expects string[]`,
      });
      return;
    }

    const normalizedItems: string[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      const matched = matchFieldOption(field, item);
      const canonical = matched ? matched.value : item;
      if (!seen.has(canonical)) {
        seen.add(canonical);
        normalizedItems.push(canonical);
      }
      if (field.options.length > 0 && !matched) {
        warnings.push({
          key: field.key,
          code: "unknown_option",
          message: `Option "${item}" is not in schema options for "${field.key}"`,
        });
      }
    }
    normalizedProperties[field.key] = normalizedItems;
  },
  relation_doc: ({ field, rawVal, normalizedProperties, errors }) => {
    if (typeof rawVal === "string") {
      normalizedProperties[field.key] = rawVal.trim();
      return;
    }
    if (Array.isArray(rawVal) && rawVal.every((v) => typeof v === "string")) {
      const normalizedIds: string[] = [];
      const seen = new Set<string>();
      for (const item of rawVal) {
        const trimmed = item.trim();
        if (trimmed && !seen.has(trimmed)) {
          seen.add(trimmed);
          normalizedIds.push(trimmed);
        }
      }
      normalizedProperties[field.key] = normalizedIds;
      return;
    }
    errors.push({
      key: field.key,
      code: "invalid_type",
      message: `Field "${field.key}" expects a document reference string or string[]`,
    });
  },
};

/**
 * Validates and normalizes `properties` against ordered Space/Template schema fields.
 * Unknown extra keys are preserved so documents remain Markdown-friendly.
 */
export function validatePropertiesAgainstSchema(
  rawProperties: Readonly<Record<string, unknown>> | null | undefined,
  fields: readonly PropertyFieldDefinition[],
): PropertySchemaValidationResult {
  const source = rawProperties ? { ...rawProperties } : {};
  const normalizedProperties: Record<string, unknown> = { ...source };
  const errors: PropertyValidationIssue[] = [];
  const warnings: PropertyValidationIssue[] = [];
  const missingRequired: string[] = [];

  for (const field of fields) {
    const rawVal = source[field.key];
    if (isEmptyPropertyValue(rawVal)) {
      if (rawVal === "") {
        delete normalizedProperties[field.key];
      }
      if (field.requiredByAgent) {
        missingRequired.push(field.key);
        warnings.push({
          key: field.key,
          code: "missing_required",
          message: `Required schema field "${field.key}" (${field.label}) is missing`,
        });
      }
      continue;
    }

    PROPERTY_FIELD_VALIDATORS[field.type]({
      field,
      rawVal,
      normalizedProperties,
      errors,
      warnings,
    });
  }

  return {
    valid: errors.length === 0,
    normalizedProperties,
    errors,
    warnings,
    missingRequired,
  };
}
