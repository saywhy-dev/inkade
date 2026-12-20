import {
  TASK_PRIORITIES,
  type DocumentSummary,
  type PropertyFieldDefinition,
  type Space,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { getTaskPriorityLabelKey } from "../shared/task-presenters.ts";
import type { BoardColumnSpec } from "./components/LibraryBoardColumn.tsx";
import { extractDocPriority } from "./document-presenters.ts";
import { PROPERTY_FIELD_STRATEGIES } from "./table/property-field-strategies.ts";

type Translate = ReturnType<typeof useInkadeTranslation>["t"];

export const BOARD_GROUP_SPACE_FIELD = "__space__";

function buildSpaceBoardColumns(
  filteredDocs: readonly DocumentSummary[],
  spaces: readonly Space[],
): readonly BoardColumnSpec[] {
  const spaceById = new Map(spaces.map((s) => [s.id, s]));
  const columns: BoardColumnSpec[] = [];
  const seen = new Set<string>();

  for (const space of spaces) {
    if (space.archivedAt !== null) continue;
    seen.add(space.id);
    columns.push({
      key: space.id,
      value: space.id,
      label: space.name,
      spaceColor: space.color,
      spaceIcon: space.icon,
    });
  }

  for (const doc of filteredDocs) {
    if (seen.has(doc.spaceId)) continue;
    seen.add(doc.spaceId);
    const space = spaceById.get(doc.spaceId);
    columns.push({
      key: doc.spaceId,
      value: doc.spaceId,
      label: space?.name ?? doc.spaceId,
      spaceColor: space?.color,
      spaceIcon: space?.icon,
    });
  }

  return columns;
}

/** Builds Board swimlanes for Space (`__space__`), virtual Priority, or custom select fields. */
export function buildBoardColumns(
  effectiveGroupField: string,
  activeFieldDef: PropertyFieldDefinition | null,
  filteredDocs: readonly DocumentSummary[],
  t: Translate,
  spaces: readonly Space[] = [],
): readonly BoardColumnSpec[] {
  if (effectiveGroupField === BOARD_GROUP_SPACE_FIELD) {
    return buildSpaceBoardColumns(filteredDocs, spaces);
  }
  if (effectiveGroupField === "priority") {
    return TASK_PRIORITIES.values.map((p) => ({
      key: p,
      value: p,
      label: p === TASK_PRIORITIES.byKey.None ? t("library.priorityNone") : t(getTaskPriorityLabelKey(p, true)),
    }));
  }
  const baseOpts: BoardColumnSpec[] = (activeFieldDef?.options ?? []).map((opt) => ({
    key: opt.value,
    value: opt.value,
    label: opt.label,
    color: opt.color,
  }));
  const known = new Set(baseOpts.map((c) => c.value));
  for (const doc of filteredDocs) {
    const raw = doc.properties?.[effectiveGroupField];
    if (typeof raw === "string" && raw.trim() && !known.has(raw)) {
      known.add(raw);
      baseOpts.push({ key: raw, value: raw, label: raw });
    }
  }
  baseOpts.push({ key: "unassigned", value: null, label: t("board.unassignedColumn") });
  return baseOpts;
}

export function groupDocsByBoardColumn(
  columns: readonly BoardColumnSpec[],
  filteredDocs: readonly DocumentSummary[],
  effectiveGroupField: string,
): Map<string | null, DocumentSummary[]> {
  const map = new Map<string | null, DocumentSummary[]>();
  for (const col of columns) map.set(col.value, []);
  for (const doc of filteredDocs) {
    if (effectiveGroupField === BOARD_GROUP_SPACE_FIELD) {
      map.get(doc.spaceId)?.push(doc);
    } else if (effectiveGroupField === "priority") {
      map.get(extractDocPriority(doc))?.push(doc);
    } else {
      const raw = doc.properties?.[effectiveGroupField];
      const bucket = typeof raw === "string" && raw.trim() && map.has(raw) ? raw : null;
      map.get(bucket)?.push(doc);
    }
  }
  return map;
}

/** Key-scoped board move: only the grouped field changes, everything else is rebased server-side. */
export function buildMovedDocPropertyChange(
  effectiveGroupField: string,
  targetBucket: string | null,
): Record<string, unknown> {
  if (effectiveGroupField === "priority") {
    return { priority: targetBucket === "none" || targetBucket === null ? null : targetBucket };
  }
  return { [effectiveGroupField]: targetBucket };
}

/**
 * Board grouping resolution:
 * 1. Saved/explicit valid group field (`__space__`, `priority`, or custom select field)
 * 2. Space custom first select field
 * 3. `__space__` (default in global Library when no custom select schema exists)
 * 4. `"priority"` fallback (single-Space without custom select schema)
 */
export function computeLibraryBoardGroupSelection({
  activeSchemaFields,
  allSchemaFields,
  boardGroupByField,
  hasActiveSpace,
}: {
  readonly activeSchemaFields: readonly PropertyFieldDefinition[];
  readonly allSchemaFields: readonly PropertyFieldDefinition[];
  readonly boardGroupByField: string | null | undefined;
  readonly hasActiveSpace: boolean;
}): {
  readonly selectFields: readonly PropertyFieldDefinition[];
  readonly effectiveGroupField: string;
  readonly activeFieldDef: PropertyFieldDefinition | null;
} {
  const baseFields = activeSchemaFields.length > 0 ? activeSchemaFields : allSchemaFields;
  const selectFields = baseFields.filter((f) => PROPERTY_FIELD_STRATEGIES[f.type].isBoardGroupable);
  const effectiveGroupField = resolveBoardGroupField(boardGroupByField, selectFields, {
    preferSpaceFallback: !hasActiveSpace,
  });
  const activeFieldDef = selectFields.find((f) => f.key === effectiveGroupField) ?? null;
  return { selectFields, effectiveGroupField, activeFieldDef };
}

export function resolveBoardGroupField(
  boardGroupByField: string | null | undefined,
  selectFields: readonly PropertyFieldDefinition[],
  options?: { readonly preferSpaceFallback?: boolean | undefined },
): string {
  if (
    boardGroupByField &&
    (boardGroupByField === BOARD_GROUP_SPACE_FIELD ||
      boardGroupByField === "priority" ||
      selectFields.some((f) => f.key === boardGroupByField))
  ) {
    return boardGroupByField;
  }
  if (selectFields[0]) return selectFields[0].key;
  if (options?.preferSpaceFallback) return BOARD_GROUP_SPACE_FIELD;
  return "priority";
}

/**
 * True when all meaningful value lanes (excluding fallback `none` / `unassigned`) are empty while
 * documents exist, indicating the active grouping carries no populated values.
 */
export function isBoardGroupingEmpty(
  columns: readonly BoardColumnSpec[],
  docsByColumn: ReadonlyMap<string | null, readonly DocumentSummary[]>,
  effectiveGroupField: string,
): boolean {
  if (effectiveGroupField === BOARD_GROUP_SPACE_FIELD) return false;
  return !columns.some((col) => {
    const isFallbackLane =
      effectiveGroupField === "priority" ? col.value === "none" : col.value === null;
    if (isFallbackLane) return false;
    return (docsByColumn.get(col.value)?.length ?? 0) > 0;
  });
}
