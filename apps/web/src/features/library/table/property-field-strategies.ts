import {
  formatPropertyScalar,
  PROPERTY_NUMBER_FORMATS,
  type PropertyFieldDefinition,
  type PropertyFieldType,
} from "@inkade/core";

export interface PropertyFieldStrategy {
  readonly aggregationFn: "sum" | "count";
  readonly defaultColumnSize: number;
  readonly isBoardGroupable: boolean;
  readonly supportsNumericSummary: boolean;
  readonly formatDisplayValue: (raw: unknown, field: PropertyFieldDefinition) => string;
  readonly formatCsvValue: (raw: unknown, field: PropertyFieldDefinition) => string;
}

function formatSelectOptionCsv(raw: unknown, field: PropertyFieldDefinition): string {
  const scalar = formatPropertyScalar(raw);
  return field.options.find((opt) => opt.value === scalar)?.label ?? scalar;
}

function formatMultiSelectCsv(raw: unknown, field: PropertyFieldDefinition): string {
  if (!Array.isArray(raw)) return formatPropertyScalar(raw);
  return raw.map((entry) => formatSelectOptionCsv(entry, field)).join(", ");
}

function formatNumberDisplay(raw: unknown, field: PropertyFieldDefinition): string {
  if (typeof raw !== "number") return formatPropertyScalar(raw);
  if (field.numberFormat === PROPERTY_NUMBER_FORMATS.byKey.Percent) return `${raw}%`;
  return field.numberUnit ? `${raw} ${field.numberUnit}` : String(raw);
}

function formatDefaultDisplay(raw: unknown): string {
  return formatPropertyScalar(raw);
}

function formatDefaultCsv(raw: unknown): string {
  return formatPropertyScalar(raw);
}

/** Exhaustive compile-time strategy registry keyed by every PropertyFieldType. */
export const PROPERTY_FIELD_STRATEGIES: Readonly<
  Record<PropertyFieldType, PropertyFieldStrategy>
> = {
  text: {
    aggregationFn: "count",
    defaultColumnSize: 150,
    isBoardGroupable: false,
    supportsNumericSummary: false,
    formatDisplayValue: formatDefaultDisplay,
    formatCsvValue: formatDefaultCsv,
  },
  number: {
    aggregationFn: "sum",
    defaultColumnSize: 110,
    isBoardGroupable: false,
    supportsNumericSummary: true,
    formatDisplayValue: formatNumberDisplay,
    formatCsvValue: formatDefaultCsv,
  },
  select: {
    aggregationFn: "count",
    defaultColumnSize: 150,
    isBoardGroupable: true,
    supportsNumericSummary: false,
    formatDisplayValue: formatDefaultDisplay,
    formatCsvValue: formatSelectOptionCsv,
  },
  multi_select: {
    aggregationFn: "count",
    defaultColumnSize: 150,
    isBoardGroupable: false,
    supportsNumericSummary: false,
    formatDisplayValue: formatDefaultDisplay,
    formatCsvValue: formatMultiSelectCsv,
  },
  date: {
    aggregationFn: "count",
    defaultColumnSize: 150,
    isBoardGroupable: false,
    supportsNumericSummary: false,
    formatDisplayValue: formatDefaultDisplay,
    formatCsvValue: formatDefaultCsv,
  },
  checkbox: {
    aggregationFn: "count",
    defaultColumnSize: 88,
    isBoardGroupable: false,
    supportsNumericSummary: false,
    formatDisplayValue: formatDefaultDisplay,
    formatCsvValue: formatDefaultCsv,
  },
  url: {
    aggregationFn: "count",
    defaultColumnSize: 150,
    isBoardGroupable: false,
    supportsNumericSummary: false,
    formatDisplayValue: formatDefaultDisplay,
    formatCsvValue: formatDefaultCsv,
  },
  relation_doc: {
    aggregationFn: "count",
    defaultColumnSize: 150,
    isBoardGroupable: false,
    supportsNumericSummary: false,
    formatDisplayValue: formatDefaultDisplay,
    formatCsvValue: formatDefaultCsv,
  },
};

export function formatSchemaPropertyCellValue(
  field: PropertyFieldDefinition,
  raw: unknown,
): string {
  if (raw === undefined || raw === null || raw === "") return "";
  return PROPERTY_FIELD_STRATEGIES[field.type].formatDisplayValue(raw, field);
}

export function formatSchemaPropertyCsvValue(
  field: PropertyFieldDefinition,
  raw: unknown,
): string {
  if (raw === undefined || raw === null) return "";
  return PROPERTY_FIELD_STRATEGIES[field.type].formatCsvValue(raw, field);
}
