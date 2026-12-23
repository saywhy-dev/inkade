import {
  PROPERTY_FIELD_TYPES,
  PROPERTY_NUMBER_FORMATS,
  PROPERTY_OPTION_COLORS,
  type PropertyFieldDefinition,
  type PropertyFieldOption,
  type PropertyFieldType,
  type PropertyNumberFormat,
  type PropertyOptionColor,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { createRandomToken } from "../../../lib/random-id.ts";

export const NUMBER_FORMAT_VALUES: readonly PropertyNumberFormat[] = PROPERTY_NUMBER_FORMATS.values;
export const EMPTY_SCHEMA_FIELDS: readonly PropertyFieldDefinition[] = [];

export interface EditableFieldDraft {
  readonly localId: string;
  readonly key: string;
  readonly label: string;
  readonly type: PropertyFieldType;
  readonly optionsText: string;
  readonly numberFormat: PropertyNumberFormat;
  readonly numberUnit: string;
  readonly showInTable: boolean;
  readonly showInCard: boolean;
  readonly requiredByAgent: boolean;
}

export function trySanitizeFieldKey(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^[^a-zA-Z_]+/, "");
  return /[a-zA-Z0-9]/.test(cleaned) ? cleaned.slice(0, 64) : "";
}

export function sanitizeFieldKey(raw: string, fallbackIndex: number): string {
  const cleaned = trySanitizeFieldKey(raw);
  return (cleaned || `field_${fallbackIndex + 1}`).slice(0, 64);
}

export function parseOptionsLines(text: string): readonly PropertyFieldOption[] {
  const seen = new Set<string>();
  const out: PropertyFieldOption[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("|").map((p) => p.trim());
    const value = (parts[0] ?? "").slice(0, 80);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const label = (parts[1] || value).slice(0, 80);
    const colorCandidate = parts[2] as PropertyOptionColor | undefined;
    const color =
      colorCandidate && PROPERTY_OPTION_COLORS.values.includes(colorCandidate)
        ? colorCandidate
        : PROPERTY_OPTION_COLORS.values[out.length % PROPERTY_OPTION_COLORS.values.length];
    out.push({ value, label, color });
  }
  return out;
}

export function serializeOptionsLines(options: readonly PropertyFieldOption[]): string {
  return options
    .map((opt) => `${opt.value}|${opt.label}${opt.color ? `|${opt.color}` : ""}`)
    .join("\n");
}

export function toDraft(field: PropertyFieldDefinition, index: number): EditableFieldDraft {
  return {
    localId: `${field.key}_${index}_${createRandomToken(4)}`,
    key: field.key,
    label: field.label,
    type: field.type,
    optionsText: serializeOptionsLines(field.options),
    numberFormat: field.numberFormat ?? "plain",
    numberUnit: field.numberUnit ?? "",
    showInTable: field.showInTable,
    showInCard: field.showInCard,
    requiredByAgent: field.requiredByAgent,
  };
}

export function createEmptyFieldDraft(index: number): EditableFieldDraft {
  return {
    localId: `new_${Date.now()}_${index}`,
    key: "",
    label: "",
    type: PROPERTY_FIELD_TYPES.byKey.Text,
    optionsText: "",
    numberFormat: PROPERTY_NUMBER_FORMATS.byKey.Plain,
    numberUnit: "",
    showInTable: true,
    showInCard: true,
    requiredByAgent: false,
  };
}

export function toFieldDefinition(
  draft: EditableFieldDraft,
  index: number,
): PropertyFieldDefinition {
  const key = sanitizeFieldKey(draft.key || draft.label, index);
  const label = draft.label.trim() || key;
  const options =
    draft.type === PROPERTY_FIELD_TYPES.byKey.Select || draft.type === PROPERTY_FIELD_TYPES.byKey.MultiSelect
      ? [...parseOptionsLines(draft.optionsText)]
      : [];
  return {
    key,
    label,
    type: draft.type,
    options,
    ...(draft.type === PROPERTY_FIELD_TYPES.byKey.Number ? { numberFormat: draft.numberFormat } : {}),
    ...(draft.type === PROPERTY_FIELD_TYPES.byKey.Number && draft.numberUnit.trim()
      ? { numberUnit: draft.numberUnit.trim() }
      : {}),
    showInTable: draft.showInTable,
    showInCard: draft.showInCard,
    requiredByAgent: draft.requiredByAgent,
  };
}

export function validateSpaceSchemaDrafts(
  drafts: readonly Pick<EditableFieldDraft, "localId" | "key" | "label">[],
  t: ReturnType<typeof useInkadeTranslation>["t"],
): Readonly<Record<string, string>> {
  const errors: Record<string, string> = {};
  const seenKeys = new Set<string>();
  for (const draft of drafts) {
    if (!draft.label.trim()) {
      errors[draft.localId] = t("schema.validationLabelRequired");
      continue;
    }
    const sanitizedKey = trySanitizeFieldKey(draft.key);
    if (!sanitizedKey) {
      errors[draft.localId] = t("schema.validationKeyRequired");
      continue;
    }
    if (seenKeys.has(sanitizedKey)) {
      errors[draft.localId] = t("schema.validationKeyDuplicate", { key: sanitizedKey });
      continue;
    }
    seenKeys.add(sanitizedKey);
  }
  return errors;
}
