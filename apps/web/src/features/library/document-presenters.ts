import {
  formatPropertyScalar,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type DocumentRecord,
  type DocumentSummary,
  type PropertyFieldDefinition,
  type Space,
  type TaskPriority,
} from "@inkade/core";
import { ADE_STATUS_META } from "@inkade/editor/core";
import { t as translateInkade } from "@inkade/i18n";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  type TaskPriorityStyleSpec,
} from "../shared/task-presenters.ts";
import {
  extractDisplayProperties,
  getDocumentExcerpt,
  type ExtractedDocumentProperties,
  type ExtractedPropertyEntry,
} from "../shell/typed-properties.ts";

type TranslateFn = typeof translateInkade;

export function extractDocPriority(doc: Pick<DocumentRecord, "properties">): TaskPriority {
  const raw = doc.properties?.["priority"];
  if (raw === "p1" || raw === "p2" || raw === "p3" || raw === "p4") {
    return raw;
  }
  return "none";
}

/** Single source of truth for displaying and exporting a document's Priority column label. */
export function formatDocumentPriorityLabel(
  doc: Pick<DocumentRecord, "properties">,
  schemaPriorityField?: PropertyFieldDefinition | null,
  t: TranslateFn = translateInkade,
): string {
  if (schemaPriorityField) {
    const raw = doc.properties?.[schemaPriorityField.key];
    if (raw !== undefined && raw !== null && raw !== "") {
      const strVal = formatPropertyScalar(raw);
      const matchedOpt = schemaPriorityField.options.find((o) => o.value === strVal);
      return matchedOpt?.label ?? strVal;
    }
    return "—";
  }
  const priority = extractDocPriority(doc);
  if (priority === "none") return "—";
  return t(getTaskPriorityLabelKey(priority, true));
}

export function isEmptyDailyDocument(doc: DocumentSummary): boolean {
  if (!doc.dailyDate || doc.pinned || doc.unreadAgentUpdate || doc.tags.length > 0) {
    return false;
  }
  const stripped = doc.excerpt
    .replace(/^#?\s*\d{4}-\d{2}-\d{2}[^\n]*\n*/u, "")
    .trim();
  return stripped.length === 0;
}

export interface AdeSummary {
  readonly total: number;
  readonly waitingCount: number;
  readonly primaryStatus: AdeThreadStatus;
}

/** Summarizes a document's bound ADE threads using shared ADE_STATUS_META priority ordering. */
export function summarizeDocAde(
  bindings: readonly AdeThreadBinding[] | undefined,
): AdeSummary | null {
  if (!bindings || bindings.length === 0) return null;
  let waitingCount = 0;
  let primaryStatus: AdeThreadStatus = bindings[0]!.status;
  for (const binding of bindings) {
    if (binding.status === "waiting_input") waitingCount += 1;
    if (ADE_STATUS_META[binding.status].priority < ADE_STATUS_META[primaryStatus].priority) {
      primaryStatus = binding.status;
    }
  }
  return {
    total: bindings.length,
    waitingCount,
    primaryStatus,
  };
}

export type LibraryListRowTone = "bulk" | "split" | "unread" | "default";
export type LibraryGridCardTone = "bulk" | "cursor" | "unread" | "default";

export function resolveListRowTone({
  isBulkSelected,
  isSplitActive,
  unreadAgentUpdate,
}: {
  readonly isBulkSelected: boolean;
  readonly isSplitActive: boolean;
  readonly unreadAgentUpdate: boolean;
}): LibraryListRowTone {
  if (isBulkSelected) return "bulk";
  if (isSplitActive) return "split";
  if (unreadAgentUpdate) return "unread";
  return "default";
}

export function resolveGridCardTone({
  isBulkSelected,
  isActiveCursor,
  unreadAgentUpdate,
}: {
  readonly isBulkSelected: boolean;
  readonly isActiveCursor: boolean;
  readonly unreadAgentUpdate: boolean;
}): LibraryGridCardTone {
  if (isBulkSelected) return "bulk";
  if (isActiveCursor) return "cursor";
  if (unreadAgentUpdate) return "unread";
  return "default";
}

export interface PresentLibraryCardInput {
  readonly doc: DocumentSummary;
  readonly space: Space | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly ade?: AdeSummary | null | undefined;
  readonly priorityField?: PropertyFieldDefinition | null | undefined;
  readonly isSelected?: boolean | undefined;
  readonly isBulkSelected?: boolean | undefined;
  readonly isSplitActive?: boolean | undefined;
  readonly isActiveCursor?: boolean | undefined;
  readonly excerptMaxLength?: number | undefined;
  readonly t?: TranslateFn | undefined;
}

export interface LibraryCardViewModel {
  readonly doc: DocumentSummary;
  readonly space: Space | undefined;
  readonly priority: TaskPriority;
  readonly priorityStyle: TaskPriorityStyleSpec;
  readonly priorityLabel: string;
  readonly adeSummary: AdeSummary | null;
  readonly propsInfo: ExtractedDocumentProperties;
  readonly cardProperties: readonly ExtractedPropertyEntry[];
  readonly firstListProperty: ExtractedPropertyEntry | null;
  readonly excerpt: string;
  readonly listRowTone: LibraryListRowTone;
  readonly gridCardTone: LibraryGridCardTone;
  readonly isListSelected: boolean;
}

/** Pure card/row view-model projection for virtualized library grid, list, and board cards. */
export function presentLibraryCard({
  doc,
  space,
  bindings,
  ade,
  priorityField,
  isSelected = false,
  isBulkSelected = false,
  isSplitActive = false,
  isActiveCursor = false,
  excerptMaxLength = 160,
  t = translateInkade,
}: PresentLibraryCardInput): LibraryCardViewModel {
  const priority = extractDocPriority(doc);
  const propsInfo = extractDisplayProperties(doc);
  const cardProperties = propsInfo.presetEntries
    .filter(
      (entry) =>
        !(entry.key === "sourceUrl" && propsInfo.sourceDomain) &&
        entry.displayValue !== propsInfo.primaryStatus,
    )
    .slice(0, 2);
  const firstListProperty =
    propsInfo.presetEntries.find(
      (entry) => !(entry.key === "sourceUrl" && propsInfo.sourceDomain),
    ) ?? null;

  return {
    doc,
    space,
    priority,
    priorityStyle: getTaskPriorityStyle(priority),
    priorityLabel: formatDocumentPriorityLabel(doc, priorityField, t),
    adeSummary: ade !== undefined ? ade : summarizeDocAde(bindings),
    propsInfo,
    cardProperties,
    firstListProperty,
    excerpt: getDocumentExcerpt(doc, excerptMaxLength),
    listRowTone: resolveListRowTone({
      isBulkSelected,
      isSplitActive,
      unreadAgentUpdate: doc.unreadAgentUpdate,
    }),
    gridCardTone: resolveGridCardTone({
      isBulkSelected,
      isActiveCursor,
      unreadAgentUpdate: doc.unreadAgentUpdate,
    }),
    isListSelected: isSelected && !isBulkSelected && !isSplitActive,
  };
}
