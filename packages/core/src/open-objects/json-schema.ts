import { assertNever } from "../domain-literals.ts";
import type { PropertyFieldDefinition } from "../types/property-schema.ts";
import { PROPERTY_FIELD_TYPES } from "../types/property-schema.ts";

type JsonSchemaNode = Record<string, unknown>;

const DETERMINISTIC_KEY_ORDER: Readonly<Record<string, number>> = {
  type: 0,
  title: 1,
  description: 2,
  format: 3,
  pattern: 4,
  enum: 5,
  items: 6,
  uniqueItems: 7,
  default: 8,
};

function sortKeys(record: JsonSchemaNode): JsonSchemaNode {
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => {
      const orderDelta =
        (DETERMINISTIC_KEY_ORDER[a] ?? 100) - (DETERMINISTIC_KEY_ORDER[b] ?? 100);
      if (orderDelta) return orderDelta;
      return a.localeCompare(b);
    }),
  );
}

function sortedEnum(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function propertySchemaForField(field: PropertyFieldDefinition): JsonSchemaNode {
  const base: JsonSchemaNode = {
    title: field.label,
    description: field.label,
    ...(field.defaultValue !== undefined ? { default: field.defaultValue } : {}),
  };
  if (field.numberUnit) {
    base.description = `${field.label} (${field.numberUnit})`;
  }

  let typed: JsonSchemaNode;
  switch (field.type) {
    case PROPERTY_FIELD_TYPES.byKey.Text:
    case PROPERTY_FIELD_TYPES.byKey.Select:
      typed = { type: "string" };
      break;
    case PROPERTY_FIELD_TYPES.byKey.Number:
      typed = { type: "number" };
      break;
    case PROPERTY_FIELD_TYPES.byKey.Checkbox:
      typed = { type: "boolean" };
      break;
    case PROPERTY_FIELD_TYPES.byKey.Date:
      typed = {
        type: "string",
        pattern: "^\\d{4}-\\d{2}-\\d{2}(?:$|[T\\s].+)",
      };
      break;
    case PROPERTY_FIELD_TYPES.byKey.Url:
      typed = {
        type: "string",
        pattern: "^(?:https?://|/api/v1/attachments/)",
      };
      break;
    case PROPERTY_FIELD_TYPES.byKey.RelationDoc:
      typed = { type: "string", pattern: "^doc_[A-Za-z0-9_-]+$" };
      break;
    case PROPERTY_FIELD_TYPES.byKey.MultiSelect:
      typed = { type: "array", items: { type: "string" }, uniqueItems: true };
      break;
    default:
      return assertNever(field.type, "PropertyFieldType");
  }

  if (field.type === PROPERTY_FIELD_TYPES.byKey.Select || field.type === PROPERTY_FIELD_TYPES.byKey.MultiSelect) {
    const values = sortedEnum(field.options.map((option) => option.value));
    if (field.type === PROPERTY_FIELD_TYPES.byKey.Select) {
      if (values.length > 0) typed.enum = values;
    } else {
      const items = typed.items as JsonSchemaNode;
      if (values.length > 0) items.enum = values;
    }
  }

  return sortKeys({ ...base, ...typed });
}

/**
 * Deterministically derives a standard JSON Schema object for `PropertyFieldDefinition[]`.
 * Property and required key order is independent of the caller's input order.
 */
export function propertyFieldsToJsonSchema(
  fields: readonly PropertyFieldDefinition[],
): Record<string, unknown> {
  const ordered = [...fields].sort((a, b) => a.key.localeCompare(b.key));
  const properties: JsonSchemaNode = {};
  const required: string[] = [];

  for (const field of ordered) {
    properties[field.key] = propertySchemaForField(field);
    if (field.requiredByAgent) required.push(field.key);
  }

  return {
    type: "object",
    additionalProperties: false,
    properties: Object.fromEntries(
      Object.entries(properties).sort(([a], [b]) => a.localeCompare(b)),
    ),
    required: [...new Set(required)].sort((a, b) => a.localeCompare(b)),
  };
}
