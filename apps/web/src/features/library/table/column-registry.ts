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

export const DEFAULT_HIDDEN_BUILTIN_COLS: ReadonlySet<string> = new Set([
  BUILTIN_COLUMN_IDS.priority,
]);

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

/** Shared sticky horizontal cell classes for Title/Select (left) and Actions (right) columns. */
export function getTableStickyColumnClass(
  columnId: string,
  options: {
    readonly isHeader?: boolean | undefined;
    readonly isHighlighted?: boolean | undefined;
  } = {},
): string {
  const { isHeader = false, isHighlighted = false } = options;
  const surface = isHeader
    ? "bg-background/95 backdrop-blur-xs"
    : isHighlighted
      ? "bg-muted"
      : "bg-background";
  const zIndex = isHeader ? "z-30" : "z-10";

  if (columnId === BUILTIN_COLUMN_IDS.select) {
    return `sticky left-0 ${zIndex} ${surface}`;
  }
  if (columnId === BUILTIN_COLUMN_IDS.title) {
    return `sticky left-9 ${zIndex} ${surface} shadow-[inset_-1px_0_0_var(--inkade-divider)]`;
  }
  if (columnId === BUILTIN_COLUMN_IDS.actions) {
    return `sticky right-0 pr-6 ${zIndex} ${surface} shadow-[inset_1px_0_0_var(--inkade-divider)]`;
  }
  return "";
}
