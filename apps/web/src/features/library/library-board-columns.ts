import { TASK_PRIORITIES, type DocumentSummary, type PropertyFieldDefinition } from "@inkade/core";
import { getTaskPriorityLabelKey } from "../shared/task-presenters.ts";
import type { BoardColumnSpec } from "./components/LibraryBoardColumn.tsx";
import { extractDocPriority } from "./document-presenters.ts";
import type { useInkadeTranslation } from "@inkade/i18n";

type Translate = ReturnType<typeof useInkadeTranslation>["t"];

/** Priority is a virtual dimension: it always wins when selected, ahead of schema select fields. */
export function buildBoardColumns(
  effectiveGroupField: string,
  activeFieldDef: PropertyFieldDefinition | null,
  filteredDocs: readonly DocumentSummary[],
  t: Translate,
): readonly BoardColumnSpec[] {
  if (effectiveGroupField === "priority") {
    return TASK_PRIORITIES.map((p) => ({
      key: p,
      value: p,
      label: p === "none" ? t("library.priorityNone") : t(getTaskPriorityLabelKey(p, true)),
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
    if (effectiveGroupField === "priority") {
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

/** Board grouping resolution: honour a valid saved group field, else the first select field. */
export function resolveBoardGroupField(
  boardGroupByField: string | null | undefined,
  selectFields: readonly PropertyFieldDefinition[],
): string {
  if (
    boardGroupByField &&
    (boardGroupByField === "priority" || selectFields.some((f) => f.key === boardGroupByField))
  ) {
    return boardGroupByField;
  }
  return selectFields[0]?.key ?? "priority";
}
