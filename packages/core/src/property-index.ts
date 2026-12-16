import type { SpaceId, WorkspaceId } from "./ids.ts";
import { parseBooleanLike } from "./normalizers-pure.ts";
import {
  isEmptyPropertyValue,
  isValidHttpOrAttachmentUrl,
  isValidPropertyDateString,
  matchFieldOption,
} from "./property-validation.ts";
import type { OpenEntityType } from "./open-objects/types.ts";
import type {
  EntityPropertyIndexRow,
  PropertyFieldDefinition,
  PropertyFieldType,
} from "./types/property-schema.ts";

export type PropertySchemaLayer =
  | readonly PropertyFieldDefinition[]
  | { readonly fields: readonly PropertyFieldDefinition[] };

export interface ResolveEffectivePropertySchemaLayers {
  readonly workspace?: PropertySchemaLayer | undefined;
  readonly spaceChain?: readonly PropertySchemaLayer[] | undefined;
  readonly project?: PropertySchemaLayer | undefined;
  readonly template?: PropertySchemaLayer | undefined;
}

function readSchemaLayerFields(layer: PropertySchemaLayer | undefined): readonly PropertyFieldDefinition[] {
  if (!layer) return [];
  return "fields" in layer ? layer.fields : layer;
}

/**
 * Resolves effective schema fields in deterministic inheritance order:
 * `workspace` base -> `spaceChain` (outer-to-inner) -> `project` -> `template`.
 * Later declarations override earlier definitions by trimmed `field.key`.
 */
export function resolveEffectivePropertySchema(
  layers: ResolveEffectivePropertySchemaLayers,
): PropertyFieldDefinition[] {
  const byKey = new Map<string, PropertyFieldDefinition>();
  const orderedLayers: readonly PropertySchemaLayer[] = [
    ...(layers.workspace ? [layers.workspace] : []),
    ...(layers.spaceChain ?? []),
    ...(layers.project ? [layers.project] : []),
    ...(layers.template ? [layers.template] : []),
  ];

  for (const layer of orderedLayers) {
    for (const field of readSchemaLayerFields(layer)) {
      const key = field.key.trim();
      if (!key) continue;
      byKey.set(key, field);
    }
  }

  return [...byKey.values()];
}

export interface ExtractEntityPropertyIndexRowsInput {
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly schemaVersion: number;
  readonly updatedAt: string;
  readonly properties: Readonly<Record<string, unknown>> | null | undefined;
  readonly fields: readonly PropertyFieldDefinition[];
}

function makeBaseIndexRow(
  input: ExtractEntityPropertyIndexRowsInput,
  fieldKey: string,
  valueIndex: number,
  values: {
    readonly valueText?: string | null | undefined;
    readonly valueNum?: number | null | undefined;
    readonly valueNumInt?: number | null | undefined;
    readonly valueDate?: string | null | undefined;
    readonly valueBool?: boolean | null | undefined;
  },
): EntityPropertyIndexRow {
  return {
    workspaceId: input.workspaceId,
    spaceId: input.spaceId,
    entityType: input.entityType,
    entityId: input.entityId,
    fieldKey,
    valueIndex,
    valueText: values.valueText ?? null,
    valueNum: values.valueNum ?? null,
    valueNumInt: values.valueNumInt ?? null,
    valueDate: values.valueDate ?? null,
    valueBool: values.valueBool ?? null,
    schemaVersion: input.schemaVersion,
    updatedAt: input.updatedAt,
  };
}

function normalizeMultiStringItems(
  rawVal: unknown,
  field: PropertyFieldDefinition | null,
): string[] {
  let rawItems: string[];
  if (Array.isArray(rawVal)) {
    if (!rawVal.every((item) => typeof item === "string")) return [];
    rawItems = rawVal.map((item) => item.trim()).filter(Boolean);
  } else if (typeof rawVal === "string") {
    rawItems = rawVal
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  } else {
    return [];
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of rawItems) {
    const canonical = field ? (matchFieldOption(field, item)?.value ?? item) : item;
    if (!seen.has(canonical)) {
      seen.add(canonical);
      deduped.push(canonical);
    }
  }
  return deduped;
}

type IndexRowExtractor = (
  input: ExtractEntityPropertyIndexRowsInput,
  field: PropertyFieldDefinition,
  rawVal: unknown,
  rows: EntityPropertyIndexRow[],
) => void;

const PROPERTY_INDEX_EXTRACTORS: Readonly<Record<PropertyFieldType, IndexRowExtractor>> = {
  text: (input, field, rawVal, rows) => {
    if (typeof rawVal === "string" || typeof rawVal === "number" || typeof rawVal === "boolean") {
      const text = String(rawVal).trim();
      if (text) rows.push(makeBaseIndexRow(input, field.key, 0, { valueText: text }));
    }
  },
  url: (input, field, rawVal, rows) => {
    if (typeof rawVal === "string" && isValidHttpOrAttachmentUrl(rawVal)) {
      rows.push(makeBaseIndexRow(input, field.key, 0, { valueText: rawVal.trim() }));
    }
  },
  select: (input, field, rawVal, rows) => {
    if (typeof rawVal !== "string") return;
    const trimmed = rawVal.trim();
    const canonical = matchFieldOption(field, trimmed)?.value ?? trimmed;
    if (canonical) {
      rows.push(makeBaseIndexRow(input, field.key, 0, { valueText: canonical }));
    }
  },
  multi_select: (input, field, rawVal, rows) => {
    const items = normalizeMultiStringItems(rawVal, field);
    items.forEach((item, idx) => {
      rows.push(makeBaseIndexRow(input, field.key, idx, { valueText: item }));
    });
  },
  relation_doc: (input, field, rawVal, rows) => {
    const docIds = normalizeMultiStringItems(rawVal, null);
    docIds.forEach((docId, idx) => {
      rows.push(makeBaseIndexRow(input, field.key, idx, { valueText: docId }));
    });
  },
  number: (input, field, rawVal, rows) => {
    const parsed =
      typeof rawVal === "number"
        ? rawVal
        : typeof rawVal === "string"
          ? Number(rawVal.trim())
          : Number.NaN;
    if (!Number.isFinite(parsed)) return;
    const valueNum = parsed === 0 ? 0 : parsed;
    const valueNumInt = Math.round(valueNum * 10000);
    rows.push(
      makeBaseIndexRow(input, field.key, 0, {
        valueNum,
        valueNumInt: valueNumInt === 0 ? 0 : valueNumInt,
      }),
    );
  },
  date: (input, field, rawVal, rows) => {
    if (typeof rawVal !== "string") return;
    const trimmed = rawVal.trim();
    if (isValidPropertyDateString(trimmed)) {
      rows.push(makeBaseIndexRow(input, field.key, 0, { valueDate: trimmed }));
    }
  },
  checkbox: (input, field, rawVal, rows) => {
    const parsed = parseBooleanLike(rawVal);
    if (parsed !== undefined) {
      rows.push(makeBaseIndexRow(input, field.key, 0, { valueBool: parsed }));
    }
  },
};

/**
 * Extracts normalized, typed `EntityPropertyIndexRow` records for DB persistence and SDK offline filtering.
 * Expands `multi_select` and multi-value `relation_doc` values across `valueIndex` (`0..n-1`),
 * and encodes numbers using fixed-point integer precision `Math.round(num * 10000)`.
 */
export function extractEntityPropertyIndexRows(
  input: ExtractEntityPropertyIndexRowsInput,
): EntityPropertyIndexRow[] {
  if (!input.properties) return [];

  const rows: EntityPropertyIndexRow[] = [];
  for (const field of input.fields) {
    const rawVal = input.properties[field.key];
    if (isEmptyPropertyValue(rawVal)) continue;
    PROPERTY_INDEX_EXTRACTORS[field.type](input, field, rawVal, rows);
  }

  return rows;
}
