import type { DocumentSortField } from "../../shell/typed-properties.ts";

/** Single source of truth for Library Power Table built-in column IDs and sortability. */
export const BUILTIN_COLUMN_IDS = {
  select: "__select__",
  title: "title",
  kind: "kind",
  space: "space",
  priority: "priority",
  properties: "properties",
  tags: "tags",
  ade: "ade",
  updatedAt: "updatedAt",
  createdAt: "createdAt",
  actions: "__actions__",
} as const;

export const RESERVED_BUILT_IN_COLS: ReadonlySet<string> = new Set([
  BUILTIN_COLUMN_IDS.select,
  BUILTIN_COLUMN_IDS.title,
  BUILTIN_COLUMN_IDS.kind,
  BUILTIN_COLUMN_IDS.space,
  BUILTIN_COLUMN_IDS.priority,
  BUILTIN_COLUMN_IDS.properties,
  BUILTIN_COLUMN_IDS.tags,
  BUILTIN_COLUMN_IDS.ade,
  BUILTIN_COLUMN_IDS.updatedAt,
  BUILTIN_COLUMN_IDS.createdAt,
  BUILTIN_COLUMN_IDS.actions,
]);

export const TOGGLEABLE_BUILTIN_COLS = [
  BUILTIN_COLUMN_IDS.kind,
  BUILTIN_COLUMN_IDS.space,
  BUILTIN_COLUMN_IDS.priority,
  BUILTIN_COLUMN_IDS.properties,
  BUILTIN_COLUMN_IDS.tags,
  BUILTIN_COLUMN_IDS.ade,
  BUILTIN_COLUMN_IDS.updatedAt,
  BUILTIN_COLUMN_IDS.createdAt,
] as const;

export const PERSISTABLE_SORT_FIELDS: ReadonlySet<DocumentSortField> = new Set([
  "updatedAt",
  "createdAt",
  "title",
  "kind",
  "space",
]);

export function isPersistableSortField(columnId: string): columnId is DocumentSortField {
  return (PERSISTABLE_SORT_FIELDS as ReadonlySet<string>).has(columnId);
}
